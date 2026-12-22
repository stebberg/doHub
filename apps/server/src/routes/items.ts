import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gt, inArray, ne, isNotNull, isNull, like, lte, or, sql } from 'drizzle-orm';
import {
  completeSchema, itemInput, itemPatch, moveItemSchema, orderSchema,
  type ItemDetail, type ItemField, type ItemHit, type TreeNode,
} from '@dohub/shared';
import type { AppContext } from '../app.js';
import type { DbOrTx } from '../db/client.js';
import { categories, categoryFields, files, itemValues, items } from '../db/schema.js';
import { requireUser } from '../lib/auth.js';
import { ApiError, badInput, notFound } from '../lib/errors.js';
import { clock } from '../lib/clock.js';
import { DEFAULT_TZ, localParts } from '../lib/time.js';
import { commentsFor, deleteItems, dirty, placeBefore, siblingsOf, subtreeIds, toFileInfo, toRows } from '../lib/store.js';
import { categoryChain, ownCategory, toField } from './categories.js';

type Item = typeof items.$inferSelect;

export async function ownItem(db: DbOrTx, userId: number, id: number): Promise<Item> {
  const [it] = await db.select().from(items).where(and(eq(items.id, id), eq(items.userId, userId)));
  if (!it) throw notFound();
  return it;
}

/** Parents of an item, top item first. */
async function ancestorsOf(db: DbOrTx, it: Item): Promise<Item[]> {
  const out: Item[] = [];
  let parentId = it.parentId;
  while (parentId && out.length < 200) {
    const [p] = await db.select().from(items).where(eq(items.id, parentId));
    if (!p) break;
    out.unshift(p);
    parentId = p.parentId;
  }
  return out;
}

export async function siblingIds(db: DbOrTx, userId: number, at: { parentId: number | null; categoryId: number | null }, exceptDone = false) {
  const rows = await db.select({ id: items.id, doneAt: items.doneAt }).from(items).where(siblingsOf(userId, at))
    .orderBy(asc(items.position), asc(items.id));
  return rows.filter((r) => !exceptDone || !r.doneAt).map((r) => r.id);
}

export async function renumber(db: DbOrTx, ids: number[]) {
  // Only rows whose place changed count as changed (for Todoist).
  for (const [i, id] of ids.entries()) await db.update(items).set({ position: i, tdDirty: dirty }).where(and(eq(items.id, id), ne(items.position, i)));
}

/** "Category › Sub › Parent item" for hits in Today, Upcoming and search. */
async function withPaths(db: DbOrTx, userId: number, rows: Item[]): Promise<ItemHit[]> {
  const cats = await db.select().from(categories).where(eq(categories.userId, userId));
  const catPath = (id: number | null): string[] => {
    const out: string[] = [];
    let c = cats.find((x) => x.id === id);
    while (c && out.length < 50) { out.unshift(c.name); c = cats.find((x) => x.id === c!.parentId); }
    return out.length ? out : ['Inbox'];
  };
  const parents = new Map<number, Item>();
  let need = [...new Set(rows.map((r) => r.parentId).filter((x): x is number => !!x))];
  while (need.length) {
    const got = await db.select().from(items).where(inArray(items.id, need));
    for (const g of got) parents.set(g.id, g);
    need = [...new Set(got.map((g) => g.parentId).filter((x): x is number => !!x && !parents.has(x)))];
  }
  const base = await toRows(db, rows);
  return base.map((r) => {
    const chain: string[] = [];
    let p = r.parentId ? parents.get(r.parentId) : undefined;
    while (p && chain.length < 50) { chain.unshift(p.title); p = p.parentId ? parents.get(p.parentId) : undefined; }
    return { ...r, path: [...catPath(r.categoryId), ...chain].join(' › ') };
  });
}

const todayParam = (q: unknown) => {
  const t = (q as { today?: string }).today;
  return t && /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : clock.now().toISOString().slice(0, 10);
};

export async function itemRoutes(app: FastifyInstance, { db }: AppContext) {
  /** Top items of a category (or the Inbox): open ones in order, or the done ones newest first. */
  app.get<{ Querystring: { category?: string; done?: string } }>('/items', async (req) => {
    const user = requireUser(req);
    const cat = req.query.category;
    const categoryId = !cat || cat === 'inbox' ? null : Number(cat);
    if (categoryId) await ownCategory(db, user.id, categoryId);
    const base = siblingsOf(user.id, { parentId: null, categoryId });
    const rows = req.query.done === '1'
      ? await db.select().from(items).where(and(base, isNotNull(items.doneAt))).orderBy(desc(items.doneAt)).limit(300)
      : await db.select().from(items).where(and(base, isNull(items.doneAt))).orderBy(asc(items.position), asc(items.id));
    const [{ n }] = (await db.select({ n: sql<number>`count(*)` }).from(items).where(and(base, isNotNull(items.doneAt)))) as [{ n: number }];
    return { items: await toRows(db, rows), doneCount: Number(n) };
  });

  /** Open items with a due date (any level): Today = due today or earlier, Upcoming = later. */
  app.get<{ Querystring: { view?: string; today?: string } }>('/items/dated', async (req) => {
    const user = requireUser(req);
    const today = todayParam(req.query);
    const when = req.query.view === 'upcoming' ? gt(items.dueDate, today) : lte(items.dueDate, today);
    const rows = await db.select().from(items)
      .where(and(eq(items.userId, user.id), isNull(items.doneAt), isNotNull(items.dueDate), when))
      .orderBy(asc(items.dueDate), sql`${items.dueTime} is null`, asc(items.dueTime), asc(items.position), asc(items.id)).limit(1000);
    return { items: await withPaths(db, user.id, rows) };
  });

  /** The foapps app's Today and widgets: open items due today or earlier (the person's own day), the first few. */
  app.get<{ Querystring: { today?: string } }>('/today', async (req) => {
    const user = requireUser(req);
    const q = req.query.today;
    const today = q && /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : localParts(clock.now(), user.timezone ?? DEFAULT_TZ).date;
    const due = and(eq(items.userId, user.id), isNull(items.doneAt), isNotNull(items.dueDate), lte(items.dueDate, today));
    const [counts] = await db.select({
      n: sql<number>`count(*)`,
      overdue: sql<number>`coalesce(sum(${items.dueDate} < ${today}), 0)`,
    }).from(items).where(due);
    const rows = await db.select().from(items).where(due)
      .orderBy(asc(items.dueDate), sql`${items.dueTime} is null`, asc(items.dueTime), asc(items.position), asc(items.id)).limit(3);
    const count = Number(counts?.n ?? 0);
    const overdue = Number(counts?.overdue ?? 0);
    return {
      count,
      summary: count === 0 ? 'Nothing due today' : `${count} task${count === 1 ? '' : 's'} due${overdue ? `, ${overdue} overdue` : ''}`,
      path: '/today',
      items: rows.map((i) => ({
        title: i.title,
        detail: i.dueDate! < today ? `Overdue · ${i.dueDate}` : i.dueTime ? `Today ${i.dueTime}` : 'Today',
        path: `/i/${i.id}`,
      })),
    };
  });

  app.get<{ Querystring: { q?: string; done?: string } }>('/items/search', async (req) => {
    const user = requireUser(req);
    const words = (req.query.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return { items: [] };
    const conds = words.map((w) => {
      const pat = `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      return or(like(items.title, pat), like(items.description, pat));
    });
    const rows = await db.select().from(items)
      .where(and(eq(items.userId, user.id), ...conds, req.query.done === '1' ? undefined : isNull(items.doneAt)))
      .orderBy(sql`${items.doneAt} is not null`, desc(items.updatedAt)).limit(200);
    return { items: await withPaths(db, user.id, rows) };
  });

  app.get<{ Params: { id: string } }>('/items/:id', async (req): Promise<{ item: ItemDetail }> => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    const [row] = await toRows(db, [it]);
    const ancestors = await ancestorsOf(db, it);
    const childRows = await db.select().from(items).where(eq(items.parentId, it.id))
      .orderBy(sql`${items.doneAt} is not null`, asc(items.position), asc(items.id));

    // Fields of the category and its parents (top category first), then kept values from elsewhere.
    const chain = (await categoryChain(db, user.id, it.categoryId)).reverse();
    const chainIds = chain.map((c) => c.id);
    const own = chainIds.length ? await db.select().from(categoryFields).where(inArray(categoryFields.categoryId, chainIds)) : [];
    own.sort((a, b) => chainIds.indexOf(a.categoryId) - chainIds.indexOf(b.categoryId) || a.position - b.position || a.id - b.id);
    const values = await db.select().from(itemValues).where(eq(itemValues.itemId, it.id));
    const valueOf = new Map(values.map((v) => [v.fieldId, v.value]));
    const foreignIds = values.map((v) => v.fieldId).filter((fid) => !own.some((f) => f.id === fid));
    const foreign = foreignIds.length
      ? await db.select({ field: categoryFields, catName: categories.name }).from(categoryFields)
        .innerJoin(categories, eq(categories.id, categoryFields.categoryId))
        .where(and(inArray(categoryFields.id, foreignIds), eq(categories.userId, user.id)))
      : [];
    const fields: ItemField[] = [
      ...own.map((f) => ({ ...toField(f), value: valueOf.get(f.id) ?? null, foreign: false, categoryName: chain.find((c) => c.id === f.categoryId)?.name ?? '' })),
      ...foreign.map(({ field, catName }) => ({ ...toField(field), value: valueOf.get(field.id) ?? null, foreign: true, categoryName: catName })),
    ];

    const fileRows = await db.select().from(files).where(eq(files.itemId, it.id)).orderBy(files.id);
    return {
      item: {
        ...row!,
        description: it.description, createdAt: it.createdAt.toISOString(), updatedAt: it.updatedAt.toISOString(),
        ancestors: ancestors.map((a) => ({ id: a.id, title: a.title, done: !!a.doneAt })),
        children: await toRows(db, childRows),
        fields,
        files: fileRows.map(toFileInfo),
        comments: await commentsFor(db, it.id),
      },
    };
  });

  /** Everything under an item, for the tree view. */
  app.get<{ Params: { id: string } }>('/items/:id/tree', async (req) => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    const ids = (await subtreeIds(db, [it.id])).filter((x) => x !== it.id);
    const rows = ids.length ? await db.select().from(items).where(inArray(items.id, ids)).orderBy(asc(items.position), asc(items.id)) : [];
    const nodes: TreeNode[] = rows.map((r) => ({ id: r.id, parentId: r.parentId, title: r.title, done: !!r.doneAt, position: r.position }));
    return { nodes };
  });

  app.post('/items', async (req) => {
    const user = requireUser(req);
    const input = itemInput.parse(req.body);
    let categoryId = input.categoryId ?? null;
    const parentId = input.parentId ?? null;
    if (parentId) categoryId = (await ownItem(db, user.id, parentId)).categoryId;
    else if (categoryId) await ownCategory(db, user.id, categoryId);
    const at = { parentId, categoryId };
    const id = await db.transaction(async (tx) => {
      const sibs = await siblingIds(tx, user.id, at);
      const [res] = await tx.insert(items).values({
        userId: user.id, categoryId, parentId, title: input.title, description: input.description ?? null,
        dueDate: input.dueDate ?? null, dueTime: input.dueDate ? input.dueTime ?? null : null, position: sibs.length, tdDirty: 1,
      });
      if (input.first) await renumber(tx, [res.insertId, ...sibs]);
      return res.insertId;
    });
    const [row] = await toRows(db, [await ownItem(db, user.id, id)]);
    return { item: row };
  });

  app.patch<{ Params: { id: string } }>('/items/:id', async (req) => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    const { values, ...rest } = itemPatch.parse(req.body);
    // No date, no time; a new date without a time keeps the old time.
    if (rest.dueDate === null) Object.assign(rest, { dueTime: null, recurrence: null });
    if (rest.dueTime && !(rest.dueDate ?? it.dueDate)) throw badInput();
    await db.transaction(async (tx) => {
      if (Object.keys(rest).length) await tx.update(items).set({ ...rest, updatedAt: clock.now(), tdDirty: dirty }).where(eq(items.id, it.id));
      if (values) {
        const fieldIds = Object.keys(values).map(Number);
        const owned = fieldIds.length ? await tx.select({ id: categoryFields.id }).from(categoryFields)
          .innerJoin(categories, eq(categories.id, categoryFields.categoryId))
          .where(and(inArray(categoryFields.id, fieldIds), eq(categories.userId, user.id))) : [];
        if (owned.length !== fieldIds.length) throw badInput();
        for (const fid of fieldIds) {
          const v = values[String(fid)];
          if (v === null || v === undefined || v === '') await tx.delete(itemValues).where(and(eq(itemValues.itemId, it.id), eq(itemValues.fieldId, fid)));
          else await tx.insert(itemValues).values({ itemId: it.id, fieldId: fid, value: v }).onDuplicateKeyUpdate({ set: { value: v } });
        }
        if (!Object.keys(rest).length) await tx.update(items).set({ updatedAt: clock.now() }).where(eq(items.id, it.id));
      }
    });
    return { ok: true };
  });

  /**
   * Marks an item done. With open subitems it answers 409 open_subitems (and how many),
   * unless `all` is set: then they are marked done too.
   */
  app.post<{ Params: { id: string } }>('/items/:id/complete', async (req, reply) => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    const { all } = completeSchema.parse(req.body ?? {});
    const ids = (await subtreeIds(db, [it.id])).filter((x) => x !== it.id);
    const open = ids.length ? await db.select({ id: items.id }).from(items).where(and(inArray(items.id, ids), isNull(items.doneAt))) : [];
    if (open.length && !all) return reply.status(409).send({ error: 'open_subitems', count: open.length });
    const now = clock.now();
    const done = [it.id, ...open.map((o) => o.id)];
    await db.update(items).set({ doneAt: now, updatedAt: now, tdDirty: dirty }).where(and(inArray(items.id, done), isNull(items.doneAt)));
    return { ok: true, completed: done.length };
  });

  /** Not done any more; done parents are reopened too (a done item can't have open subitems). */
  app.post<{ Params: { id: string } }>('/items/:id/reopen', async (req) => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    const ids = [it.id, ...(await ancestorsOf(db, it)).filter((a) => a.doneAt).map((a) => a.id)];
    await db.update(items).set({ doneAt: null, updatedAt: clock.now(), tdDirty: dirty }).where(inArray(items.id, ids));
    return { ok: true };
  });

  /** Into a category (null = Inbox), under another item, or back to the top of its category. */
  app.post<{ Params: { id: string } }>('/items/:id/move', async (req) => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    const input = moveItemSchema.parse(req.body);
    let to: { parentId: number | null; categoryId: number | null };
    if ('parentId' in input) {
      const target = await ownItem(db, user.id, input.parentId);
      if ((await subtreeIds(db, [it.id])).includes(target.id)) throw new ApiError(400, 'into_itself');
      to = { parentId: target.id, categoryId: target.categoryId };
    } else if ('categoryId' in input) {
      if (input.categoryId) await ownCategory(db, user.id, input.categoryId);
      to = { parentId: null, categoryId: input.categoryId };
    } else {
      to = { parentId: null, categoryId: it.categoryId };
    }
    await db.transaction(async (tx) => {
      await tx.update(items).set({ parentId: to.parentId, categoryId: to.categoryId, updatedAt: clock.now(), tdDirty: dirty }).where(eq(items.id, it.id));
      if (to.categoryId !== it.categoryId) {
        const sub = (await subtreeIds(tx, [it.id])).filter((x) => x !== it.id);
        if (sub.length) await tx.update(items).set({ categoryId: to.categoryId }).where(inArray(items.id, sub));
      }
      await renumber(tx, placeBefore(await siblingIds(tx, user.id, to), it.id, input.beforeId));
      if (to.parentId !== it.parentId || to.categoryId !== it.categoryId) await renumber(tx, await siblingIds(tx, user.id, it));
    });
    return { ok: true };
  });

  /** New order of siblings (ids not among them are ignored). */
  app.put('/items/order', async (req) => {
    const user = requireUser(req);
    const { ids } = orderSchema.parse(req.body);
    if (!ids.length) return { ok: true };
    const first = await ownItem(db, user.id, ids[0]!);
    const sibs = await siblingIds(db, user.id, first);
    const ordered = [...ids.filter((x) => sibs.includes(x)), ...sibs.filter((x) => !ids.includes(x))];
    await renumber(db, ordered);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/items/:id', async (req) => {
    const user = requireUser(req);
    const it = await ownItem(db, user.id, Number(req.params.id));
    await db.transaction(async (tx) => {
      await deleteItems(tx, user.id, [it.id]);
      await renumber(tx, await siblingIds(tx, user.id, it));
    });
    return { ok: true };
  });
}
