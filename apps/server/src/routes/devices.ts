import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gt, inArray, isNull, lt } from 'drizzle-orm';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { config } from '../config.js';
import { comments, devices, imports, items, pairings, users } from '../db/schema.js';
import { DEVICE_TOKEN_PREFIX, requireUser, tokenHash } from '../lib/auth.js';
import { ApiError, notFound } from '../lib/errors.js';
import { clock } from '../lib/clock.js';
import { ownCategory } from './categories.js';
import { renumber, siblingIds } from './items.js';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const PAIR_MINUTES = 10;
/** Letters and digits that can't be mistaken for each other. */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, (_, i) => (i === 4 ? '-' : '') + CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
/** "abcd efgh", "ABCDEFGH" and "ABCD-EFGH" are the same code. */
const normalizeCode = (code: string) => {
  const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
};

const codeInput = z.object({ code: z.string().trim().min(4).max(20) });
const importInput = z.object({
  /** Where it came from, e.g. "jira:https://jira.example.com:ABC-123". */
  key: z.string().trim().min(1).max(190),
  title: z.string().trim().min(1).max(500),
  description: z.string().max(200_000).optional(),
  categoryId: z.number().int().positive().nullable().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  comments: z.array(z.string().min(1).max(100_000)).max(200).optional(),
});

export interface DeviceView { id: string; name: string; createdAt: string; lastSeenAt: string | null; appVersion: string | null; current: boolean }

/**
 * The doHub Windows app.
 *
 * Signing in works like a TV app: the app asks for a pairing and shows a code; the person opens do.foapps.com/pair,
 * logged in, and approves it. The app asks every few seconds and then gets its device token (only the hash is kept).
 * With it the app may do what the web page does (lib/auth.ts), and bring in Jira tickets (POST /import).
 */
export async function deviceRoutes(app: FastifyInstance, { db }: AppContext) {
  // ---- From the app, before it is signed in ----

  app.post('/device/pair/start', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
    const pairingId = randomBytes(24).toString('base64url');
    const code = newCode();
    await db.delete(pairings).where(lt(pairings.expiresAt, clock.now()));
    await db.insert(pairings).values({
      id: sha256(pairingId), codeHash: sha256(code), deviceName: name,
      expiresAt: new Date(clock.now().getTime() + PAIR_MINUTES * 60_000),
    });
    return { pairingId, code, url: `${config.appUrl}/pair?code=${code}`, expiresInSeconds: PAIR_MINUTES * 60 };
  });

  app.post('/device/pair/finish', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { pairingId } = z.object({ pairingId: z.string().min(10).max(100) }).parse(req.body);
    const [p] = await db.select().from(pairings).where(eq(pairings.id, sha256(pairingId)));
    if (!p || p.expiresAt < clock.now()) {
      if (p) await db.delete(pairings).where(eq(pairings.id, p.id));
      return { status: 'expired' };
    }
    if (!p.userId) return { status: 'pending' };
    await db.delete(pairings).where(eq(pairings.id, p.id));
    const [user] = await db.select().from(users).where(eq(users.id, p.userId));
    if (!user) return { status: 'expired' };
    const token = DEVICE_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    await db.insert(devices).values({ id: randomBytes(12).toString('base64url'), userId: user.id, name: p.deviceName, tokenHash: tokenHash(token) });
    return { status: 'approved', token, account: { nickname: user.nickname, email: user.email } };
  });

  // ---- From the app, signed in ----

  /** Signs this computer out: its token stops working. */
  app.delete('/device', async (req) => {
    requireUser(req);
    if (req.deviceId) await db.delete(devices).where(eq(devices.id, req.deviceId));
    return { ok: true };
  });

  /** Which of these keys were brought in already (so the app needn't fetch their details). */
  app.post('/import/known', async (req) => {
    const user = requireUser(req);
    const { keys } = z.object({ keys: z.array(z.string().max(190)).max(500) }).parse(req.body);
    if (!keys.length) return { known: [] };
    const rows = await db.select({ key: imports.sourceKey }).from(imports).where(and(eq(imports.userId, user.id), inArray(imports.sourceKey, keys)));
    return { known: rows.map((r) => r.key) };
  });

  /** Brings one thing in as an item at the top of a list (Inbox when no category), once per key. */
  app.post('/import', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const user = requireUser(req);
    const input = importInput.parse(req.body);
    const categoryId = input.categoryId ?? null;
    if (categoryId) await ownCategory(db, user.id, categoryId);
    const result = await db.transaction(async (tx) => {
      const [known] = await tx.select().from(imports).where(and(eq(imports.userId, user.id), eq(imports.sourceKey, input.key))).for('update');
      if (known) return { status: 'exists' as const, itemId: known.itemId };
      const at = { parentId: null, categoryId };
      const sibs = await siblingIds(tx, user.id, at);
      const [res] = await tx.insert(items).values({
        userId: user.id, categoryId, parentId: null, title: input.title, description: input.description || null,
        dueDate: input.dueDate ?? null, position: 0, tdDirty: 1,
      });
      await renumber(tx, [res.insertId, ...sibs]);
      for (const body of input.comments ?? []) await tx.insert(comments).values({ itemId: res.insertId, userId: user.id, body, tdDirty: 1 });
      await tx.insert(imports).values({ userId: user.id, sourceKey: input.key, itemId: res.insertId });
      return { status: 'created' as const, itemId: res.insertId };
    });
    return result;
  });

  // ---- From the web page (logged in) ----

  /** What the pairing page shows before approving: the computer's name. */
  app.get('/pair', async (req) => {
    requireUser(req);
    const { code } = codeInput.parse(req.query);
    const [p] = await db.select().from(pairings)
      .where(and(eq(pairings.codeHash, sha256(normalizeCode(code))), gt(pairings.expiresAt, clock.now()), isNull(pairings.userId)));
    if (!p) throw new ApiError(404, 'pair_not_found');
    return { deviceName: p.deviceName };
  });

  app.post('/pair/approve', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => {
    const user = requireUser(req);
    if (req.deviceId) throw new ApiError(403, 'forbidden');
    const { code } = codeInput.parse(req.body);
    const [p] = await db.select().from(pairings)
      .where(and(eq(pairings.codeHash, sha256(normalizeCode(code))), gt(pairings.expiresAt, clock.now()), isNull(pairings.userId)));
    if (!p) throw new ApiError(404, 'pair_not_found');
    await db.update(pairings).set({ userId: user.id }).where(eq(pairings.id, p.id));
    return { ok: true, deviceName: p.deviceName };
  });

  app.get('/devices', async (req) => {
    const user = requireUser(req);
    const rows = await db.select().from(devices).where(eq(devices.userId, user.id)).orderBy(asc(devices.createdAt));
    return {
      devices: rows.map((d): DeviceView => ({
        id: d.id, name: d.name, createdAt: d.createdAt.toISOString(), lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
        appVersion: d.appVersion, current: d.id === req.deviceId,
      })),
    };
  });

  /** Signs a computer out from the web page. */
  app.delete<{ Params: { id: string } }>('/devices/:id', async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.string().min(10).max(24) }).parse(req.params);
    const res = await db.delete(devices).where(and(eq(devices.id, id), eq(devices.userId, user.id)));
    if (!(res[0] as { affectedRows?: number }).affectedRows) throw notFound();
    return { ok: true };
  });
}
