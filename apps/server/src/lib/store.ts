import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Comment, FileInfo, ItemRow } from '@dohub/shared';
import type { DbOrTx } from '../db/client.js';
import { comments, files, itemValues, items, tdDeletes, users } from '../db/schema.js';
import { config } from '../config.js';

// ---- Files on disk ----

export const fileDir = (userId: number) => path.join(config.dataDir, 'files', String(userId));
export const filePath = (userId: number, key: string) => path.join(fileDir(userId), key);
export const thumbPath = (userId: number, key: string) => path.join(fileDir(userId), `${key}.thumb.jpg`);
export const newStorageKey = () => randomBytes(16).toString('hex');

export function removeStored(userId: number, key: string) {
  for (const p of [filePath(userId, key), thumbPath(userId, key)]) fs.rm(p, { force: true }, () => undefined);
}

/** Images a browser can show safely (no SVG: it can carry script). */
export const isViewableImage = (mime: string) => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(mime);

export function toFileInfo(f: typeof files.$inferSelect): FileInfo {
  return {
    id: f.id, name: f.name, mime: f.mime, size: f.size, width: f.width, height: f.height,
    hasThumb: f.hasThumb, isImage: isViewableImage(f.mime), createdAt: f.createdAt.toISOString(),
  };
}

// ---- Items ----

/** The item and everything under it (ids), in no particular order. */
export async function subtreeIds(db: DbOrTx, rootIds: number[]): Promise<number[]> {
  const all = [...rootIds];
  let level = rootIds;
  while (level.length) {
    const rows = await db.select({ id: items.id }).from(items).where(inArray(items.parentId, level));
    level = rows.map((r) => r.id).filter((x) => !all.includes(x));
    all.push(...level);
  }
  return all;
}

// ---- Todoist sync bookkeeping ----

/** "Changed here since the last push to Todoist" (a counter, so a change during a push isn't lost). */
export const dirty = sql`td_dirty + 1`;

/** Remembers Todoist ids of deleted things so the next sync deletes them there too (only when connected). */
export async function rememberDeletes(db: DbOrTx, userId: number, kind: 'item' | 'project' | 'section' | 'note', todoistIds: (string | null)[]) {
  const tids = todoistIds.filter((x): x is string => !!x);
  if (!tids.length) return;
  const [u] = await db.select({ status: users.tdStatus, direction: users.tdDirection }).from(users).where(eq(users.id, userId));
  // Nothing goes to Todoist when it's off, or when syncing only from Todoist.
  if (!u || u.status === 'off' || u.direction === 'from') return;
  await db.insert(tdDeletes).values(tids.map((t) => ({
    userId, kind: kind === 'project' && t.startsWith('section:') ? 'section' : kind,
    todoistId: t.replace(/^section:/, ''),
  })));
}

/**
 * Deletes items with their subitems, values, comments and files (also on disk).
 * `fromTodoist`: the deletion came from Todoist, so nothing is sent back there.
 */
export async function deleteItems(db: DbOrTx, userId: number, rootIds: number[], fromTodoist = false) {
  if (!rootIds.length) return;
  const ids = await subtreeIds(db, rootIds);
  if (!fromTodoist) {
    const tops = await db.select({ tid: items.todoistId }).from(items).where(inArray(items.id, rootIds));
    await rememberDeletes(db, userId, 'item', tops.map((t) => t.tid));
  }
  const commentRows = await db.select({ id: comments.id }).from(comments).where(inArray(comments.itemId, ids));
  const commentIds = commentRows.map((c) => c.id);
  const fileRows = await db.select().from(files).where(and(eq(files.userId, userId),
    commentIds.length ? sql`(${inArray(files.itemId, ids)} OR ${inArray(files.commentId, commentIds)})` : inArray(files.itemId, ids)));
  if (fileRows.length) await db.delete(files).where(inArray(files.id, fileRows.map((f) => f.id)));
  if (commentIds.length) await db.delete(comments).where(inArray(comments.id, commentIds));
  await db.delete(itemValues).where(inArray(itemValues.itemId, ids));
  await db.delete(items).where(and(eq(items.userId, userId), inArray(items.id, ids)));
  for (const f of fileRows) removeStored(userId, f.storageKey);
}

/** List rows with subitem, comment and file counts. */
export async function toRows(db: DbOrTx, rows: (typeof items.$inferSelect)[]): Promise<ItemRow[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const subs = await db.select({
    parentId: items.parentId,
    total: sql<number>`count(*)`,
    open: sql<number>`sum(case when ${items.doneAt} is null then 1 else 0 end)`,
  }).from(items).where(inArray(items.parentId, ids)).groupBy(items.parentId);
  const coms = await db.select({ itemId: comments.itemId, n: sql<number>`count(*)` })
    .from(comments).where(inArray(comments.itemId, ids)).groupBy(comments.itemId);
  const fils = await db.select({ itemId: files.itemId, n: sql<number>`count(*)` })
    .from(files).where(inArray(files.itemId, ids)).groupBy(files.itemId);
  const sub = new Map(subs.map((s) => [s.parentId, s]));
  const com = new Map(coms.map((c) => [c.itemId, Number(c.n)]));
  const fil = new Map(fils.map((f) => [f.itemId, Number(f.n)]));
  return rows.map((r) => ({
    id: r.id, categoryId: r.categoryId, parentId: r.parentId, title: r.title,
    hasDescription: !!r.description?.trim(), position: r.position, dueDate: r.dueDate,
    dueTime: r.dueDate ? r.dueTime : null, recurrence: r.recurrence,
    done: !!r.doneAt, doneAt: r.doneAt?.toISOString() ?? null,
    subOpen: Number(sub.get(r.id)?.open ?? 0), subTotal: Number(sub.get(r.id)?.total ?? 0),
    commentCount: com.get(r.id) ?? 0, fileCount: fil.get(r.id) ?? 0,
  }));
}

/** Sibling condition for items: same parent, or for top items the same category. */
export function siblingsOf(userId: number, it: { parentId: number | null; categoryId: number | null }) {
  return it.parentId
    ? and(eq(items.userId, userId), eq(items.parentId, it.parentId))
    : and(eq(items.userId, userId), isNull(items.parentId), it.categoryId ? eq(items.categoryId, it.categoryId) : isNull(items.categoryId));
}

/** New order of ids: `moving` taken out and put before `beforeId` (or last). */
export function placeBefore(ids: number[], moving: number, beforeId: number | null | undefined): number[] {
  const rest = ids.filter((x) => x !== moving);
  const at = beforeId ? rest.indexOf(beforeId) : -1;
  if (at < 0) rest.push(moving);
  else rest.splice(at, 0, moving);
  return rest;
}

export async function commentsFor(db: DbOrTx, itemId: number): Promise<Comment[]> {
  const rows = await db.select().from(comments).where(eq(comments.itemId, itemId)).orderBy(comments.createdAt, comments.id);
  if (!rows.length) return [];
  const fileRows = await db.select().from(files).where(inArray(files.commentId, rows.map((c) => c.id))).orderBy(files.id);
  return rows.map((c) => ({
    id: c.id, body: c.body, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(),
    files: fileRows.filter((f) => f.commentId === c.id).map(toFileInfo),
  }));
}
