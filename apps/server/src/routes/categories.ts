import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  categoryInput, categoryPatch, fieldInput, fieldPatch, moveCategorySchema, orderSchema,
  type Category, type Field,
} from '@dohub/shared';
import type { AppContext } from '../app.js';
import type { DbOrTx } from '../db/client.js';
import { categories, categoryFields, itemValues, items } from '../db/schema.js';
import { requireUser } from '../lib/auth.js';
import { badInput, notFound } from '../lib/errors.js';
import { deleteItems, dirty, placeBefore, rememberDeletes } from '../lib/store.js';

export function toField(f: typeof categoryFields.$inferSelect): Field {
  let options: string[] | null = null;
  try { options = f.options ? JSON.parse(f.options) : null; } catch { /* ignore */ }
  return { id: f.id, categoryId: f.categoryId, name: f.name, type: f.type, options, position: f.position };
}

export async function ownCategory(db: DbOrTx, userId: number, id: number) {
  const [c] = await db.select().from(categories).where(and(eq(categories.id, id), eq(categories.userId, userId)));
  if (!c) throw notFound();
  return c;
}

/** The category and all categories under it. */
export async function categorySubtree(db: DbOrTx, userId: number, id: number): Promise<number[]> {
  const all = await db.select({ id: categories.id, parentId: categories.parentId }).from(categories).where(eq(categories.userId, userId));
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const c of all) if (c.parentId === out[i]) out.push(c.id);
  return out;
}

/** The category and its parents, nearest first. */
export async function categoryChain(db: DbOrTx, userId: number, id: number | null) {
  if (!id) return [];
  const all = await db.select().from(categories).where(eq(categories.userId, userId));
  const chain: (typeof categories.$inferSelect)[] = [];
  let cur = all.find((c) => c.id === id);
  while (cur && chain.length < 100) { chain.push(cur); cur = all.find((c) => c.id === cur!.parentId); }
  return chain;
}

async function renumber(db: DbOrTx, ids: number[]) {
  for (const [i, id] of ids.entries()) await db.update(categories).set({ position: i, tdDirty: dirty }).where(and(eq(categories.id, id), ne(categories.position, i)));
}

const siblingCond = (userId: number, parentId: number | null) =>
  and(eq(categories.userId, userId), parentId ? eq(categories.parentId, parentId) : isNull(categories.parentId));

export async function categoryRoutes(app: FastifyInstance, { db }: AppContext) {
  app.get('/categories', async (req) => {
    const user = requireUser(req);
    const rows = await db.select().from(categories).where(eq(categories.userId, user.id)).orderBy(asc(categories.position), asc(categories.id));
    const counts = await db.select({ categoryId: items.categoryId, n: sql<number>`count(*)` }).from(items)
      .where(and(eq(items.userId, user.id), isNull(items.doneAt), isNull(items.parentId))).groupBy(items.categoryId);
    const count = new Map(counts.map((c) => [c.categoryId, Number(c.n)]));
    const list: Category[] = rows.map((c) => ({
      id: c.id, parentId: c.parentId, name: c.name, icon: c.icon, color: c.color, position: c.position, openCount: count.get(c.id) ?? 0,
    }));
    return { categories: list, inboxCount: count.get(null) ?? 0 };
  });

  app.post('/categories', async (req) => {
    const user = requireUser(req);
    const input = categoryInput.parse(req.body);
    const parentId = input.parentId ?? null;
    if (parentId) await ownCategory(db, user.id, parentId);
    const [{ max }] = (await db.select({ max: sql<number | null>`max(${categories.position})` }).from(categories)
      .where(siblingCond(user.id, parentId))) as [{ max: number | null }];
    const [res] = await db.insert(categories).values({
      userId: user.id, parentId, name: input.name, icon: input.icon ?? null, color: input.color ?? null, position: (max ?? -1) + 1, tdDirty: 1,
    });
    return { id: res.insertId };
  });

  app.patch<{ Params: { id: string } }>('/categories/:id', async (req) => {
    const user = requireUser(req);
    const c = await ownCategory(db, user.id, Number(req.params.id));
    const input = categoryPatch.parse(req.body);
    if (Object.keys(input).length) await db.update(categories).set({ ...input, ...(input.name !== undefined && { tdDirty: dirty }) }).where(eq(categories.id, c.id));
    return { ok: true };
  });

  /** Move under another category (or to the top level), before a sibling or last. */
  app.post<{ Params: { id: string } }>('/categories/:id/move', async (req) => {
    const user = requireUser(req);
    const c = await ownCategory(db, user.id, Number(req.params.id));
    const { parentId, beforeId } = moveCategorySchema.parse(req.body);
    if (parentId) {
      await ownCategory(db, user.id, parentId);
      if ((await categorySubtree(db, user.id, c.id)).includes(parentId)) throw badInput();
    }
    await db.transaction(async (tx) => {
      await tx.update(categories).set({ parentId, tdDirty: dirty }).where(eq(categories.id, c.id));
      const sibs = await tx.select({ id: categories.id }).from(categories).where(siblingCond(user.id, parentId))
        .orderBy(asc(categories.position), asc(categories.id));
      await renumber(tx, placeBefore(sibs.map((s) => s.id), c.id, beforeId));
      if (c.parentId !== parentId) {
        const old = await tx.select({ id: categories.id }).from(categories).where(siblingCond(user.id, c.parentId))
          .orderBy(asc(categories.position), asc(categories.id));
        await renumber(tx, old.map((s) => s.id));
      }
    });
    return { ok: true };
  });

  /** What deleting would remove (for the confirmation). */
  app.get<{ Params: { id: string } }>('/categories/:id/usage', async (req) => {
    const user = requireUser(req);
    const c = await ownCategory(db, user.id, Number(req.params.id));
    const ids = await categorySubtree(db, user.id, c.id);
    const [{ n }] = (await db.select({ n: sql<number>`count(*)` }).from(items)
      .where(and(eq(items.userId, user.id), inArray(items.categoryId, ids)))) as [{ n: number }];
    return { categories: ids.length - 1, items: Number(n) };
  });

  /** Deletes the category, its subcategories and everything in them. */
  app.delete<{ Params: { id: string } }>('/categories/:id', async (req) => {
    const user = requireUser(req);
    const c = await ownCategory(db, user.id, Number(req.params.id));
    const ids = await categorySubtree(db, user.id, c.id);
    await db.transaction(async (tx) => {
      const top = await tx.select({ id: items.id }).from(items)
        .where(and(eq(items.userId, user.id), inArray(items.categoryId, ids)));
      await deleteItems(tx, user.id, top.map((t) => t.id));
      const fieldRows = await tx.select({ id: categoryFields.id }).from(categoryFields).where(inArray(categoryFields.categoryId, ids));
      if (fieldRows.length) {
        await tx.delete(itemValues).where(inArray(itemValues.fieldId, fieldRows.map((f) => f.id)));
        await tx.delete(categoryFields).where(inArray(categoryFields.categoryId, ids));
      }
      const tids = await tx.select({ tid: categories.todoistId }).from(categories).where(inArray(categories.id, ids));
      await rememberDeletes(tx, user.id, 'project', tids.map((t) => t.tid));
      await tx.delete(categories).where(and(eq(categories.userId, user.id), inArray(categories.id, ids)));
    });
    return { ok: true };
  });

  // ---- Custom fields ----

  app.get<{ Params: { id: string } }>('/categories/:id/fields', async (req) => {
    const user = requireUser(req);
    const c = await ownCategory(db, user.id, Number(req.params.id));
    const rows = await db.select().from(categoryFields).where(eq(categoryFields.categoryId, c.id)).orderBy(asc(categoryFields.position), asc(categoryFields.id));
    return { fields: rows.map(toField) };
  });

  app.post<{ Params: { id: string } }>('/categories/:id/fields', async (req) => {
    const user = requireUser(req);
    const c = await ownCategory(db, user.id, Number(req.params.id));
    const input = fieldInput.parse(req.body);
    const [{ max }] = (await db.select({ max: sql<number | null>`max(${categoryFields.position})` }).from(categoryFields)
      .where(eq(categoryFields.categoryId, c.id))) as [{ max: number | null }];
    const [res] = await db.insert(categoryFields).values({
      categoryId: c.id, name: input.name, type: input.type,
      options: input.type === 'select' && input.options?.length ? JSON.stringify(input.options) : null, position: (max ?? -1) + 1,
    });
    return { id: res.insertId };
  });

  app.put<{ Params: { id: string } }>('/categories/:id/fields/order', async (req) => {
    const user = requireUser(req);
    const c = await ownCategory(db, user.id, Number(req.params.id));
    const { ids } = orderSchema.parse(req.body);
    for (const [i, id] of ids.entries()) {
      await db.update(categoryFields).set({ position: i }).where(and(eq(categoryFields.id, id), eq(categoryFields.categoryId, c.id)));
    }
    return { ok: true };
  });

  const ownField = async (userId: number, id: number) => {
    const [f] = await db.select({ field: categoryFields }).from(categoryFields)
      .innerJoin(categories, eq(categories.id, categoryFields.categoryId))
      .where(and(eq(categoryFields.id, id), eq(categories.userId, userId)));
    if (!f) throw notFound();
    return f.field;
  };

  app.patch<{ Params: { id: string } }>('/fields/:id', async (req) => {
    const user = requireUser(req);
    const f = await ownField(user.id, Number(req.params.id));
    const input = fieldPatch.parse(req.body);
    const type = input.type ?? f.type;
    await db.update(categoryFields).set({
      ...(input.name !== undefined && { name: input.name }),
      type,
      ...(input.options !== undefined || input.type !== undefined
        ? { options: type === 'select' && input.options?.length ? JSON.stringify(input.options) : type === 'select' ? f.options : null }
        : {}),
    }).where(eq(categoryFields.id, f.id));
    return { ok: true };
  });

  /** Removes the field and its value on every item. */
  app.delete<{ Params: { id: string } }>('/fields/:id', async (req) => {
    const user = requireUser(req);
    const f = await ownField(user.id, Number(req.params.id));
    await db.delete(itemValues).where(eq(itemValues.fieldId, f.id));
    await db.delete(categoryFields).where(eq(categoryFields.id, f.id));
    return { ok: true };
  });
}
