import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { and, eq } from 'drizzle-orm';
import { commentInput } from '@dohub/shared';
import type { AppContext } from '../app.js';
import { comments, files, items } from '../db/schema.js';
import { requireUser } from '../lib/auth.js';
import { ApiError, badInput, notFound } from '../lib/errors.js';
import { clock } from '../lib/clock.js';
import { config } from '../config.js';
import { dirty, fileDir, filePath, isViewableImage, newStorageKey, rememberDeletes, removeStored, thumbPath, toFileInfo } from '../lib/store.js';
import { ownItem } from './items.js';

const MAX_THUMB = 400 * 1024;

/** Filename for Content-Disposition: plain ASCII fallback plus the real name (RFC 5987). */
const disposition = (kind: 'inline' | 'attachment', name: string) =>
  `${kind}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export async function fileRoutes(app: FastifyInstance, { db }: AppContext) {
  const ownComment = async (userId: number, id: number) => {
    const [c] = await db.select().from(comments).where(and(eq(comments.id, id), eq(comments.userId, userId)));
    if (!c) throw notFound();
    return c;
  };

  // ---- Comments ----

  app.post<{ Params: { id: string } }>('/items/:id/comments', async (req) => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    const { body } = commentInput.parse(req.body);
    const [res] = await db.insert(comments).values({ itemId: it.id, userId: user.id, body, tdDirty: 1 });
    await db.update(items).set({ updatedAt: clock.now() }).where(eq(items.id, it.id));
    return { id: res.insertId };
  });

  app.patch<{ Params: { id: string } }>('/comments/:id', async (req) => {
    const user = requireUser(req);
    const c = await ownComment(user.id, Number(req.params.id));
    const { body } = commentInput.parse(req.body);
    await db.update(comments).set({ body, updatedAt: clock.now(), tdDirty: dirty }).where(eq(comments.id, c.id));
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/comments/:id', async (req) => {
    const user = requireUser(req);
    const c = await ownComment(user.id, Number(req.params.id));
    const fileRows = await db.select().from(files).where(eq(files.commentId, c.id));
    await db.delete(files).where(eq(files.commentId, c.id));
    await rememberDeletes(db, user.id, 'note', [c.todoistId]);
    await db.delete(comments).where(eq(comments.id, c.id));
    for (const f of fileRows) removeStored(user.id, f.storageKey);
    return { ok: true };
  });

  // ---- Files ----

  /**
   * Upload one file to an item or a comment (multipart: itemId or commentId first, then `file`,
   * optionally `thumb` – a small JPEG the browser made of an image – and its width/height).
   */
  app.post('/files', async (req) => {
    const user = requireUser(req);
    const fields: Record<string, string> = {};
    let stored: { key: string; name: string; mime: string; size: number } | null = null;
    let thumb = false;
    try {
      for await (const part of req.parts({ limits: { fileSize: config.maxUploadBytes, files: 2, fields: 10 } })) {
        if (part.type === 'field') { fields[part.fieldname] = String(part.value).slice(0, 100); continue; }
        if (part.fieldname === 'file' && !stored) {
          fs.mkdirSync(fileDir(user.id), { recursive: true });
          const key = newStorageKey();
          await pipeline(part.file, fs.createWriteStream(filePath(user.id, key)));
          stored = { key, name: (part.filename || 'file').slice(0, 255), mime: (part.mimetype || 'application/octet-stream').slice(0, 120), size: 0 };
          if (part.file.truncated) throw new ApiError(413, 'too_large');
          stored.size = fs.statSync(filePath(user.id, stored.key)).size;
        } else if (part.fieldname === 'thumb' && stored && isViewableImage(stored.mime)) {
          const buf = await part.toBuffer();
          if (buf.length <= MAX_THUMB && buf[0] === 0xff && buf[1] === 0xd8) {
            fs.writeFileSync(thumbPath(user.id, stored.key), buf);
            thumb = true;
          }
        } else {
          part.file.resume();
        }
      }
      if (!stored) throw badInput();
      const itemId = fields.itemId ? Number(fields.itemId) : null;
      const commentId = fields.commentId ? Number(fields.commentId) : null;
      if (!!itemId === !!commentId) throw badInput();
      if (itemId) await ownItem(db, user.id, itemId);
      if (commentId) await ownComment(user.id, commentId);
      const dim = (v?: string) => (v && /^\d{1,6}$/.test(v) ? Number(v) : null);
      const [res] = await db.insert(files).values({
        userId: user.id, itemId, commentId, name: stored.name, mime: stored.mime, size: stored.size,
        width: dim(fields.width), height: dim(fields.height), hasThumb: thumb, storageKey: stored.key,
      });
      const [row] = await db.select().from(files).where(eq(files.id, res.insertId));
      return { file: toFileInfo(row!) };
    } catch (err) {
      if (stored) removeStored(user.id, stored.key);
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new ApiError(413, 'too_large');
      throw err;
    }
  });

  const ownFile = async (userId: number, id: number) => {
    const [f] = await db.select().from(files).where(and(eq(files.id, id), eq(files.userId, userId)));
    if (!f) throw notFound();
    return f;
  };

  /** Images open in the browser; other files (and ?download=1) are downloaded. */
  app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/files/:id', async (req, reply) => {
    const user = requireUser(req);
    const f = await ownFile(user.id, Number(req.params.id));
    const p = filePath(user.id, f.storageKey);
    if (!fs.existsSync(p)) throw notFound();
    const inline = isViewableImage(f.mime) && req.query.download !== '1';
    return reply
      .header('content-type', inline ? f.mime : 'application/octet-stream')
      .header('content-length', fs.statSync(p).size)
      .header('content-disposition', disposition(inline ? 'inline' : 'attachment', f.name))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'")
      .header('cache-control', 'private, max-age=86400')
      .send(fs.createReadStream(p));
  });

  app.get<{ Params: { id: string } }>('/files/:id/thumb', async (req, reply) => {
    const user = requireUser(req);
    const f = await ownFile(user.id, Number(req.params.id));
    const p = thumbPath(user.id, f.storageKey);
    if (!f.hasThumb || !fs.existsSync(p)) throw notFound();
    return reply.header('content-type', 'image/jpeg').header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=604800').send(fs.createReadStream(p));
  });

  app.delete<{ Params: { id: string } }>('/files/:id', async (req) => {
    const user = requireUser(req);
    const f = await ownFile(user.id, Number(req.params.id));
    await db.delete(files).where(eq(files.id, f.id));
    removeStored(user.id, f.storageKey);
    return { ok: true };
  });
}
