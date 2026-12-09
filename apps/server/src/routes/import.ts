import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { todoistImportSchema, type TodoistImportResult } from '@dohub/shared';
import type { AppContext } from '../app.js';
import { categories, comments, files, items } from '../db/schema.js';
import { requireUser } from '../lib/auth.js';
import { ApiError } from '../lib/errors.js';
import { config } from '../config.js';
import { fileDir, filePath, newStorageKey } from '../lib/store.js';

export type TodoistFetch = (url: string, init: RequestInit) => Promise<Response>;

const SYNC_URL = 'https://api.todoist.com/api/v1/sync';

interface TProject { id: string; name: string; parent_id: string | null; child_order: number; inbox_project?: boolean; is_deleted?: boolean; is_archived?: boolean }
interface TSection { id: string; name: string; project_id: string; section_order: number; is_deleted?: boolean; is_archived?: boolean }
interface TItem {
  id: string; content: string; description?: string; project_id: string; section_id: string | null; parent_id: string | null;
  child_order: number; checked?: boolean; is_deleted?: boolean; due?: { date?: string } | null; completed_at?: string | null; added_at?: string;
}
interface TNote {
  id: string; item_id: string; content: string; posted_at?: string; is_deleted?: boolean;
  file_attachment?: { file_name?: string; file_type?: string; file_url?: string; file_size?: number } | null;
}

/**
 * One-time import from Todoist with the person's API token: one full sync (well inside Todoist's limits),
 * then projects and sections become categories, tasks and subtasks items, and comments (with files) comments.
 * Things imported before (same Todoist id) are skipped, so running it again only adds what is new.
 */
export async function importRoutes(app: FastifyInstance, { db, todoistFetch }: AppContext) {
  const fetcher: TodoistFetch = todoistFetch ?? ((url, init) => fetch(url, init));

  app.post('/import/todoist', {
    config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: (req) => String(req.user?.id ?? req.ip) } },
  }, async (req): Promise<TodoistImportResult> => {
    const user = requireUser(req);
    const { token } = todoistImportSchema.parse(req.body);
    const auth = { authorization: `Bearer ${token}` };

    const res = await fetcher(SYNC_URL, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ sync_token: '*', resource_types: JSON.stringify(['projects', 'sections', 'items', 'notes']) }).toString(),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    if (!res) throw new ApiError(502, 'todoist_unreachable');
    if (res.status === 401 || res.status === 403) throw new ApiError(400, 'todoist_token');
    if (res.status === 429) throw new ApiError(429, 'todoist_rate_limited');
    if (!res.ok) throw new ApiError(502, 'todoist_failed');
    const data = await res.json() as { projects?: TProject[]; sections?: TSection[]; items?: TItem[]; notes?: TNote[] };

    const live = <T extends { is_deleted?: boolean; is_archived?: boolean }>(xs: T[] | undefined) => (xs ?? []).filter((x) => !x.is_deleted && !x.is_archived);
    const projects = live(data.projects);
    const sections = live(data.sections);
    const tItems = live(data.items);
    const notes = live(data.notes);

    // What came from Todoist before.
    const known = async <T extends typeof categories | typeof items | typeof comments>(table: T) => {
      const rows = await db.select({ id: table.id, tid: table.todoistId }).from(table as typeof items)
        .where(and(eq(table.userId, user.id), isNotNull(table.todoistId)));
      return new Map(rows.map((r) => [r.tid!, r.id]));
    };
    const catOf = await known(categories);
    const itemOf = await known(items);
    const commentOf = await known(comments);
    const result: TodoistImportResult = { categories: 0, items: 0, comments: 0, files: 0, skippedFiles: 0 };
    const nextPos = async (parentId: number | null) => {
      const [{ max }] = (await db.select({ max: sql<number | null>`max(${categories.position})` }).from(categories)
        .where(and(eq(categories.userId, user.id), parentId ? eq(categories.parentId, parentId) : sql`${categories.parentId} is null`))) as [{ max: number | null }];
      return (max ?? -1) + 1;
    };

    // Projects (parents before children), the Inbox project is the Inbox.
    const inbox = new Set(projects.filter((p) => p.inbox_project).map((p) => p.id));
    const pending = projects.filter((p) => !p.inbox_project).sort((a, b) => a.child_order - b.child_order);
    for (let guard = 0; pending.length && guard < 1000; guard++) {
      const i = pending.findIndex((p) => !p.parent_id || inbox.has(p.parent_id) || catOf.has(p.parent_id) || !pending.some((q) => q.id === p.parent_id));
      const p = pending.splice(i < 0 ? 0 : i, 1)[0]!;
      if (catOf.has(p.id)) continue;
      const parentId = p.parent_id ? catOf.get(p.parent_id) ?? null : null;
      const [r] = await db.insert(categories).values({ userId: user.id, parentId, name: p.name.slice(0, 200), position: await nextPos(parentId), todoistId: p.id });
      catOf.set(p.id, r.insertId);
      result.categories++;
    }
    // Sections become subcategories of their project (in the Inbox they are left out: their tasks go to the Inbox).
    const sectionCat = new Map<string, number | null>();
    for (const s of [...sections].sort((a, b) => a.section_order - b.section_order)) {
      if (inbox.has(s.project_id)) { sectionCat.set(s.id, null); continue; }
      const key = `section:${s.id}`;
      let id = catOf.get(key);
      if (!id) {
        const parentId = catOf.get(s.project_id) ?? null;
        const [r] = await db.insert(categories).values({ userId: user.id, parentId, name: s.name.slice(0, 200), position: await nextPos(parentId), todoistId: key });
        id = r.insertId;
        catOf.set(key, id);
        result.categories++;
      }
      sectionCat.set(s.id, id);
    }

    // Tasks, parents before subtasks.
    const categoryFor = (t: TItem) => (t.section_id && sectionCat.has(t.section_id) ? sectionCat.get(t.section_id)! : inbox.has(t.project_id) ? null : catOf.get(t.project_id) ?? null);
    const todo = [...tItems].sort((a, b) => a.child_order - b.child_order);
    for (let guard = 0; todo.length && guard < 100_000; guard++) {
      const i = todo.findIndex((t) => !t.parent_id || itemOf.has(t.parent_id) || !todo.some((q) => q.id === t.parent_id));
      const t = todo.splice(i < 0 ? 0 : i, 1)[0]!;
      if (itemOf.has(t.id)) continue;
      const parentId = t.parent_id ? itemOf.get(t.parent_id) ?? null : null;
      const due = t.due?.date?.slice(0, 10);
      const [r] = await db.insert(items).values({
        userId: user.id, parentId, categoryId: parentId ? null : categoryFor(t), title: (t.content || '(untitled)').slice(0, 500),
        description: t.description?.trim() ? t.description : null, position: t.child_order ?? 0,
        dueDate: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
        doneAt: t.checked ? new Date(t.completed_at ?? Date.now()) : null, todoistId: t.id,
      });
      if (parentId) {
        // A subitem lives in its top item's category.
        const [p] = await db.select({ categoryId: items.categoryId }).from(items).where(eq(items.id, parentId));
        await db.update(items).set({ categoryId: p?.categoryId ?? null }).where(eq(items.id, r.insertId));
      }
      itemOf.set(t.id, r.insertId);
      result.items++;
    }

    // Comments, with their files downloaded from Todoist.
    for (const n of notes) {
      const itemId = itemOf.get(n.item_id);
      if (!itemId || commentOf.has(n.id)) continue;
      const [r] = await db.insert(comments).values({
        itemId, userId: user.id, body: n.content ?? '', todoistId: n.id,
        ...(n.posted_at ? { createdAt: new Date(n.posted_at), updatedAt: new Date(n.posted_at) } : {}),
      });
      commentOf.set(n.id, r.insertId);
      result.comments++;
      const fa = n.file_attachment;
      if (!fa?.file_url) continue;
      if ((fa.file_size ?? 0) > config.maxUploadBytes || !/^https:\/\//.test(fa.file_url)) { result.skippedFiles++; continue; }
      try {
        const fr = await fetcher(fa.file_url, { headers: auth, signal: AbortSignal.timeout(60_000) });
        if (!fr.ok) throw new Error(String(fr.status));
        const buf = Buffer.from(await fr.arrayBuffer());
        if (buf.length > config.maxUploadBytes) throw new Error('too large');
        fs.mkdirSync(fileDir(user.id), { recursive: true });
        const key = newStorageKey();
        fs.writeFileSync(filePath(user.id, key), buf);
        await db.insert(files).values({
          userId: user.id, commentId: r.insertId, name: (fa.file_name || 'file').slice(0, 255),
          mime: (fa.file_type || 'application/octet-stream').slice(0, 120), size: buf.length, storageKey: key,
        });
        result.files++;
      } catch {
        result.skippedFiles++;
      }
    }
    // Todoist's own order numbers may have gaps: number the siblings 0..n again.
    await db.execute(sql`
      UPDATE items i JOIN (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id, coalesce(category_id, 0), coalesce(parent_id, 0) ORDER BY position, id) - 1 AS pos
        FROM items WHERE user_id = ${user.id}
      ) o ON o.id = i.id SET i.position = o.pos`);
    return result;
  });
}
