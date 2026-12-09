import fs from 'node:fs';
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { categories, categoryFields, comments, files, itemValues, items, tdDeletes, users } from '../db/schema.js';
import { config } from '../config.js';
import { clock } from './clock.js';
import { deleteItems, fileDir, filePath, newStorageKey, removeStored } from './store.js';
import { unseal } from './secrets.js';
import { DEFAULT_TZ, isTimeZone, localParts } from './time.js';
import {
  newUuid, todoistSync, TodoistError,
  type Fetch, type TCommand, type TCommandError, type TDue, type TItem, type TNote, type TProject, type TSection, type TSyncResponse,
} from './todoist.js';

/*
 * Two-way sync with Todoist.
 *
 * Every synced row keeps `td_state`: what Todoist had at the last sync. A change made here bumps `td_dirty`.
 * A sync first pushes the dirty rows (only the fields that differ from td_state, so Todoist merges field by field),
 * then reads Todoist's changes since the last sync token. For each field: changed only in Todoist → taken;
 * changed only here → kept (and pushed); changed on both sides → the newer one wins (Todoist's updated_at vs ours).
 *
 * Mapping: the Todoist Inbox is the Inbox, projects are categories, sections are subcategories
 * (todoist_id "section:<id>"), tasks are items, task comments are comments.
 * Not synced: custom fields, files on items (comment files only come in), category icons and colours.
 */

type Item = typeof items.$inferSelect;
type Cat = typeof categories.$inferSelect;
type Com = typeof comments.$inferSelect;
type User = typeof users.$inferSelect;

interface Due { d: string; t: string | null; r: string | null; l?: string | null }
/** Where a task is, in Todoist ids. */
interface Loc { p: string | null; s: string | null; par: string | null }
interface ItemState { title: string; desc: string; due: Due | null; done: boolean; loc: Loc; order: number; pos: number }
interface CatState { kind: 'project' | 'section'; name: string; parent: string | null; order: number; pos: number; skip?: string }
interface ComState { body: string }

const parse = <T>(s: string | null | undefined): T | null => { if (!s) return null; try { return JSON.parse(s) as T; } catch { return null; } };
const json = (v: unknown) => JSON.stringify(v);
const isSection = (tid: string | null | undefined) => !!tid?.startsWith('section:');

// ---- Due dates ----

/** Todoist's due → local date, time and repeat (UTC times shown in the person's zone). */
export function dueFromTd(due: TDue | null | undefined, tz: string): Due | null {
  if (!due?.date) return null;
  const s = due.date;
  let d: string;
  let t: string | null;
  if (s.length === 10) { d = s; t = null; }
  else if (s.endsWith('Z')) { const p = localParts(new Date(s), tz); d = p.date; t = p.time; }
  else { d = s.slice(0, 10); t = s.slice(11, 16); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || (t !== null && !/^\d{2}:\d{2}$/.test(t))) return null;
  return { d, t, r: due.is_recurring && due.string ? due.string.slice(0, 200) : null, l: due.lang ?? null };
}

/** Local due → Todoist's (a time is "floating": the same clock time wherever you are). */
export function dueToTd(due: Due | null): Record<string, unknown> | null {
  if (!due) return null;
  const date = due.t ? `${due.d}T${due.t}:00` : due.d;
  return due.r ? { date, string: due.r, lang: due.l ?? 'en', is_recurring: true } : { date };
}

const dueEq = (a: Due | null | undefined, b: Due | null | undefined) =>
  (a?.d ?? null) === (b?.d ?? null) && (a?.t ?? null) === (b?.t ?? null) && (a?.r ?? null) === (b?.r ?? null);
const localDue = (L: Item): Due | null => (L.dueDate ? { d: L.dueDate, t: L.dueTime, r: L.recurrence } : null);

// ---- One sync run for one person ----

class Run {
  tz: string;
  inbox: string | null;
  cats = new Map<number, Cat>();
  items = new Map<number, Item>();
  catByTid = new Map<string, number>();
  itemByTid = new Map<string, number>();
  /** Things created in Todoist during this run, before the real id is known. */
  temp = new Map<string, string>();
  tempOfCat = new Map<number, string>();
  tempOfItem = new Map<number, string>();
  queue: { cmd: TCommand; done: (ok: boolean, err?: TCommandError) => void }[] = [];
  finishers: Promise<unknown>[] = [];
  errors: string[] = [];
  /** Changes from Todoist applied here (the web app reloads when > 0). */
  applied = 0;
  /**
   * Only doHub → Todoist: a pull then just links what already exists on both sides (by id, or by name on the
   * first sync) and records Todoist's state, so the push knows what to change. Nothing here is added, changed or deleted.
   */
  linkOnly = false;

  constructor(public db: Db, public user: User, public token: string, public fetcher: Fetch) {
    this.tz = user.timezone ?? DEFAULT_TZ;
    this.inbox = user.tdInboxId;
  }

  async load() {
    const uid = this.user.id;
    this.cats = new Map((await this.db.select().from(categories).where(eq(categories.userId, uid))).map((c) => [c.id, c]));
    this.items = new Map((await this.db.select().from(items).where(eq(items.userId, uid))).map((i) => [i.id, i]));
    this.catByTid = new Map([...this.cats.values()].filter((c) => c.todoistId).map((c) => [c.todoistId!, c.id]));
    this.itemByTid = new Map([...this.items.values()].filter((i) => i.todoistId).map((i) => [i.todoistId!, i.id]));
  }

  catTid = (id: number) => this.cats.get(id)?.todoistId ?? this.tempOfCat.get(id) ?? null;
  itemTid = (id: number) => this.items.get(id)?.todoistId ?? this.tempOfItem.get(id) ?? null;

  /** Where an item belongs in Todoist; null when its parent isn't there (yet). */
  locOf(L: Item): Loc | null {
    if (L.parentId) { const par = this.itemTid(L.parentId); return par ? { p: null, s: null, par } : null; }
    let c = L.categoryId ? this.cats.get(L.categoryId) : undefined;
    while (c && (!this.catTid(c.id) || parse<CatState>(c.tdState)?.skip)) c = c.parentId ? this.cats.get(c.parentId) : undefined;
    if (!c) return { p: this.inbox, s: null, par: null };
    const tid = this.catTid(c.id)!;
    if (isSection(tid)) return { p: parse<CatState>(c.tdState)?.parent ?? null, s: tid.slice(8), par: null };
    return { p: tid, s: null, par: null };
  }

  /** A Todoist place as local parent/category (undefined: not known here). */
  toLocal(loc: Loc): { parentId: number | null; categoryId: number | null | undefined } {
    if (loc.par) {
      const parentId = this.itemByTid.get(loc.par);
      if (parentId) return { parentId, categoryId: this.items.get(parentId)?.categoryId ?? null };
    }
    if (loc.s && this.catByTid.has(`section:${loc.s}`)) return { parentId: null, categoryId: this.catByTid.get(`section:${loc.s}`)! };
    if (!loc.p || loc.p === this.inbox) return { parentId: null, categoryId: null };
    return { parentId: null, categoryId: this.catByTid.get(loc.p) };
  }

  locMatches(L: Item, loc: Loc) {
    const t = this.toLocal(loc);
    if (L.parentId || t.parentId) return t.parentId === L.parentId;
    return t.categoryId === L.categoryId;
  }

  /** Categories inside `id` (itself included). */
  catSubtree(id: number): number[] {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const c of this.cats.values()) if (c.parentId === out[i] && !out.includes(c.id)) out.push(c.id);
    return out;
  }

  // ---- Commands ----

  add(type: string, args: Record<string, unknown>, done: (ok: boolean, err?: TCommandError) => void, tempId?: string) {
    this.queue.push({ cmd: { type, uuid: newUuid(), args, ...(tempId && { temp_id: tempId }) }, done });
  }

  /** Counts an entity's commands; `finish` runs once all have answered. */
  track(finish: (errors: TCommandError[]) => Promise<unknown>) {
    let left = 0;
    const errs: TCommandError[] = [];
    let armed = false;
    const fire = () => { if (armed && left === 0) this.finishers.push(finish(errs)); };
    return {
      cb: () => { left++; return (ok: boolean, err?: TCommandError) => { left--; if (!ok && err) errs.push(err); fire(); }; },
      arm: () => { armed = true; fire(); },
    };
  }

  resolve(v: unknown): unknown {
    if (typeof v === 'string') return this.temp.get(v) ?? v;
    if (Array.isArray(v)) return v.map((x) => this.resolve(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.resolve(x)]));
    return v;
  }

  async flush() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, 100);
      const res = await todoistSync(this.fetcher, this.token, {
        commands: json(batch.map((b) => ({ ...b.cmd, args: this.resolve(b.cmd.args) }))),
      });
      for (const [k, v] of Object.entries(res.temp_id_mapping ?? {})) this.temp.set(k, v);
      for (const b of batch) {
        const st = res.sync_status?.[b.cmd.uuid];
        if (st === 'ok') b.done(true);
        else {
          const err = st ?? { error: 'No answer from Todoist' };
          this.errors.push(`${b.cmd.type}: ${err.error ?? 'failed'}`);
          b.done(false, err);
        }
      }
      await Promise.all(this.finishers.splice(0));
    }
    await Promise.all(this.finishers.splice(0));
  }

  /** A bad request won't get better by repeating it; anything else is tried again next time. */
  static terminal = (errs: TCommandError[]) => errs.every((e) => (e.http_code ?? 400) < 500 && e.http_code !== 429);

  // ---- Push: changes made here → Todoist ----

  async push() {
    await this.load();
    const uid = this.user.id;

    // Deleted here.
    const dels = await this.db.select().from(tdDeletes).where(eq(tdDeletes.userId, uid));
    for (const d of dels) {
      this.add(`${d.kind}_delete`, { id: d.todoistId }, () => { this.finishers.push(this.db.delete(tdDeletes).where(eq(tdDeletes.id, d.id))); });
    }
    await this.flush();

    await this.pushCategories();
    await this.flush();
    await this.pushItems();
    await this.flush();
    await this.pushComments();
    await this.flush();
  }

  depth(id: number, parentOf: (id: number) => number | null | undefined) {
    let n = 0;
    for (let p = parentOf(id); p && n < 100; p = parentOf(p)) n++;
    return n;
  }

  async pushCategories() {
    const dirty = [...this.cats.values()].filter((c) => c.tdDirty > 0)
      .sort((a, b) => this.depth(a.id, (x) => this.cats.get(x)?.parentId) - this.depth(b.id, (x) => this.cats.get(x)?.parentId));
    const reorder = new Set<string>();
    for (const c of dirty) {
      const S = parse<CatState>(c.tdState);
      const parent = c.parentId ? this.cats.get(c.parentId) : undefined;
      const parentTid = parent ? this.catTid(parent.id) : null;
      const parentIsSection = isSection(parentTid) || !!(parent && parse<CatState>(parent.tdState)?.skip);
      const version = c.tdDirty;
      const kindNow = isSection(c.todoistId) ? 'section' : 'project';
      const parentNow = kindNow === 'section' ? (parent && !isSection(parentTid) ? parentTid : undefined) : parentTid;
      const t = this.track(async (errs) => {
        if (errs.length && !Run.terminal(errs)) return;
        const tid = c.todoistId ?? (this.tempOfCat.has(c.id) ? this.temp.get(this.tempOfCat.get(c.id)!) : undefined);
        if (!tid) { await this.clean('cat', c.id, version); return; }
        const state: CatState = isSection(tid)
          ? { kind: 'section', name: c.name, parent: (parentNow && (this.temp.get(parentNow) ?? parentNow)) || (S?.parent ?? null), order: c.position, pos: c.position }
          : { kind: 'project', name: c.name, parent: parentTid ? (this.temp.get(parentTid) ?? parentTid) : null, order: c.position, pos: c.position };
        if (errs.length && S) Object.assign(state, { name: S.name, parent: S.parent });
        c.todoistId = tid;
        c.tdState = json(state);
        this.catByTid.set(tid, c.id);
        await this.db.update(categories).set({ todoistId: tid, tdState: c.tdState }).where(eq(categories.id, c.id));
        await this.clean('cat', c.id, version);
      });

      if (!c.todoistId) {
        if (parentIsSection) {
          // Todoist sections can't hold anything but tasks: this category stays here; its items go to the section.
          await this.db.update(categories).set({ tdState: json({ ...(S ?? {}), skip: 'nesting' }) }).where(eq(categories.id, c.id));
          c.tdState = json({ ...(S ?? {}), skip: 'nesting' });
          await this.clean('cat', c.id, version);
          continue;
        }
        if (parent && !parentTid) continue; // its parent isn't in Todoist yet
        const temp = newUuid();
        this.tempOfCat.set(c.id, temp);
        this.add('project_add', { name: c.name, ...(parentTid && { parent_id: parentTid }), child_order: c.position }, t.cb(), temp);
        t.arm();
        continue;
      }
      const kind = isSection(c.todoistId) ? 'section' : 'project';
      const id = c.todoistId.replace(/^section:/, '');
      if (!S || S.name !== c.name) this.add(`${kind}_update`, { id, name: c.name }, t.cb());
      const parentBefore = S?.parent ?? null;
      const movedHere = kind === 'section'
        ? !(parent && this.catByTid.get(parentBefore ?? '') === parent.id)
        : (parentBefore ? this.catByTid.get(parentBefore) ?? null : null) !== (parent?.id ?? null);
      if (S && movedHere) {
        if (kind === 'section' && parentNow) this.add('section_move', { id, project_id: parentNow }, t.cb());
        else if (kind === 'project' && !parentIsSection) this.add('project_move', { id, parent_id: parentNow ?? null }, t.cb());
        else this.errors.push(`“${c.name}” can't be placed like that in Todoist.`);
      }
      if (!S || S.pos !== c.position) reorder.add(`${kind}:${c.parentId ?? 0}`);
      t.arm();
    }
    for (const key of reorder) {
      const [kind, parent] = key.split(':') as ['project' | 'section', string];
      const sibs = [...this.cats.values()].filter((c) => (c.parentId ?? 0) === Number(parent) && c.todoistId && isSection(c.todoistId) === (kind === 'section'))
        .sort((a, b) => a.position - b.position);
      if (sibs.length < 2) continue;
      if (kind === 'project') this.add('project_reorder', { projects: sibs.map((s) => ({ id: s.todoistId, child_order: s.position })) }, () => undefined);
      else this.add('section_reorder', { sections: sibs.map((s) => ({ id: s.todoistId!.slice(8), section_order: s.position })) }, () => undefined);
    }
  }

  async pushItems() {
    const parentOf = (x: number) => this.items.get(x)?.parentId;
    const dirty = [...this.items.values()].filter((i) => i.tdDirty > 0)
      .sort((a, b) => this.depth(a.id, parentOf) - this.depth(b.id, parentOf));
    const reorder = new Set<string>();
    for (const L of dirty) {
      const S = parse<ItemState>(L.tdState);
      const version = L.tdDirty;
      const loc = this.locOf(L);
      const due = localDue(L);
      if (due && S?.due?.r === due.r) due.l = S.due.l;
      const t = this.track(async (errs) => {
        if (errs.length && !Run.terminal(errs)) return;
        const tid = L.todoistId ?? (this.tempOfItem.has(L.id) ? this.temp.get(this.tempOfItem.get(L.id)!) : undefined);
        if (tid && !errs.length) {
          const realLoc = loc ? this.resolve(loc) as Loc : S?.loc ?? { p: null, s: null, par: null };
          const state: ItemState = { title: L.title, desc: L.description ?? '', due, done: !!L.doneAt, loc: realLoc, order: L.position, pos: L.position };
          L.todoistId = tid;
          L.tdState = json(state);
          this.itemByTid.set(tid, L.id);
          await this.db.update(items).set({ todoistId: tid, tdState: L.tdState }).where(eq(items.id, L.id));
        } else if (tid && !L.todoistId) {
          L.todoistId = tid;
          await this.db.update(items).set({ todoistId: tid }).where(eq(items.id, L.id));
        }
        await this.clean('item', L.id, version);
      });

      if (!L.todoistId) {
        if (L.doneAt || !loc) continue; // done things aren't sent as new; a subitem waits for its parent
        const temp = newUuid();
        this.tempOfItem.set(L.id, temp);
        this.add('item_add', {
          content: L.title, description: L.description ?? '', child_order: L.position,
          ...(loc.par ? { parent_id: loc.par } : { project_id: loc.p, ...(loc.s && { section_id: loc.s }) }),
          ...(due && { due: dueToTd(due) }),
        }, t.cb(), temp);
        t.arm();
        continue;
      }
      const upd: Record<string, unknown> = {};
      if (!S || S.title !== L.title) upd.content = L.title;
      if (!S || S.desc !== (L.description ?? '')) upd.description = L.description ?? '';
      if (!S || !dueEq(S.due, due)) upd.due = dueToTd(due);
      if (Object.keys(upd).length) this.add('item_update', { id: L.todoistId, ...upd }, t.cb());
      if (loc && S && !this.locMatches(L, S.loc)) {
        this.add('item_move', { id: L.todoistId, ...(loc.par ? { parent_id: loc.par } : loc.s ? { section_id: loc.s } : { project_id: loc.p }) }, t.cb());
      }
      if (!S || S.done !== !!L.doneAt) {
        // item_close does what Todoist's apps do: a repeating task moves to its next date.
        this.add(L.doneAt ? 'item_close' : 'item_uncomplete', { id: L.todoistId }, t.cb());
      }
      if (!S || S.pos !== L.position) reorder.add(L.parentId ? `p${L.parentId}` : `c${L.categoryId ?? 0}`);
      t.arm();
    }
    for (const key of reorder) {
      const sibs = [...this.items.values()].filter((i) => (key[0] === 'p'
        ? i.parentId === Number(key.slice(1))
        : !i.parentId && (i.categoryId ?? 0) === Number(key.slice(1))) && this.itemTid(i.id) && !i.doneAt)
        .sort((a, b) => a.position - b.position);
      if (sibs.length < 2) continue;
      this.add('item_reorder', { items: sibs.map((s) => ({ id: this.itemTid(s.id), child_order: s.position })) }, () => undefined);
    }
  }

  async pushComments() {
    const dirty = await this.db.select().from(comments).where(and(eq(comments.userId, this.user.id), sql`${comments.tdDirty} > 0`));
    for (const C of dirty) {
      const S = parse<ComState>(C.tdState);
      const version = C.tdDirty;
      const t = this.track(async (errs) => {
        if (errs.length && !Run.terminal(errs)) return;
        const tid = C.todoistId ?? this.temp.get(`note-${C.id}`);
        if (tid && !errs.length) await this.db.update(comments).set({ todoistId: tid, tdState: json({ body: C.body } satisfies ComState) }).where(eq(comments.id, C.id));
        await this.clean('comment', C.id, version);
      });
      if (!C.todoistId) {
        const itemTid = this.itemTid(C.itemId);
        if (!itemTid) continue; // its item isn't in Todoist (yet)
        this.add('note_add', { item_id: itemTid, content: C.body }, t.cb(), `note-${C.id}`);
      } else if (!S || S.body !== C.body) {
        this.add('note_update', { id: C.todoistId, content: C.body }, t.cb());
      }
      t.arm();
    }
  }

  /** Not dirty any more – unless it changed again while we were pushing. */
  async clean(kind: 'item' | 'cat' | 'comment', id: number, version: number) {
    const table = kind === 'item' ? items : kind === 'cat' ? categories : comments;
    await this.db.update(table).set({ tdDirty: 0 }).where(and(eq(table.id, id), eq(table.tdDirty, version)));
  }

  // ---- Pull: Todoist's changes → here ----

  async pull(opts: { linkOnly?: boolean } = {}) {
    this.linkOnly = !!opts.linkOnly;
    const full = !this.user.tdSyncToken;
    const res: TSyncResponse = await todoistSync(this.fetcher, this.token, {
      sync_token: this.user.tdSyncToken ?? '*',
      resource_types: json(['user', 'projects', 'sections', 'items', 'notes']),
    });
    await this.load();
    if (res.user?.inbox_project_id) this.inbox = res.user.inbox_project_id;
    const tz = res.user?.tz_info?.timezone;
    if (!this.user.timezone && tz && isTimeZone(tz)) { this.tz = tz; this.user.timezone = tz; }
    for (const p of res.projects ?? []) if (p.inbox_project) this.inbox = p.id;

    await this.pullProjects(res.projects ?? [], full);
    await this.pullSections(res.sections ?? [], full);
    await this.pullItems(res.items ?? [], full);
    await this.pullNotes(res.notes ?? []);
    await this.renumber();

    this.user.tdSyncToken = res.sync_token ?? this.user.tdSyncToken;
    await this.db.update(users).set({ tdSyncToken: this.user.tdSyncToken, tdInboxId: this.inbox, timezone: this.user.timezone })
      .where(eq(users.id, this.user.id));
  }

  /** Parents before children (by a parent id within the same list). */
  static parentsFirst<T extends { id: string }>(list: T[], parentOf: (x: T) => string | null | undefined): T[] {
    const ids = new Set(list.map((x) => x.id));
    const byId = new Map(list.map((x) => [x.id, x]));
    const depth = (x: T) => { let n = 0; for (let p = parentOf(x); p && ids.has(p) && n < 100; p = parentOf(byId.get(p)!)) n++; return n; };
    return [...list].sort((a, b) => depth(a) - depth(b));
  }

  async deleteCategoryLocal(id: number) {
    const ids = this.catSubtree(id);
    const top = [...this.items.values()].filter((i) => i.categoryId !== null && ids.includes(i.categoryId) && !i.parentId).map((i) => i.id);
    await deleteItems(this.db, this.user.id, top, true);
    const fieldRows = await this.db.select({ id: categoryFields.id }).from(categoryFields).where(inArray(categoryFields.categoryId, ids));
    if (fieldRows.length) {
      await this.db.delete(itemValues).where(inArray(itemValues.fieldId, fieldRows.map((f) => f.id)));
      await this.db.delete(categoryFields).where(inArray(categoryFields.categoryId, ids));
    }
    await this.db.delete(categories).where(and(eq(categories.userId, this.user.id), inArray(categories.id, ids)));
    await this.load();
    this.applied++;
  }

  /** Puts a Todoist project or section here (new, matched by name on the first sync, or updated). */
  async upsertCategory(tid: string, remote: CatState, parentId: number | null, full: boolean) {
    let c = this.catByTid.has(tid) ? this.cats.get(this.catByTid.get(tid)!) : undefined;
    if (!c && full) {
      c = [...this.cats.values()].find((x) => !x.todoistId && x.parentId === parentId && x.name.toLowerCase() === remote.name.toLowerCase());
    }
    if (!c && this.linkOnly) return;
    if (!c) {
      const [r] = await this.db.insert(categories).values({
        userId: this.user.id, parentId, name: remote.name, position: remote.order, todoistId: tid, tdState: json({ ...remote, pos: remote.order }),
      });
      const [row] = await this.db.select().from(categories).where(eq(categories.id, r.insertId));
      this.cats.set(row!.id, row!);
      this.catByTid.set(tid, row!.id);
      this.applied++;
      return;
    }
    const S = parse<CatState>(c.tdState);
    const set: Partial<Cat> = {};
    if ((!S || S.name !== remote.name) && c.name !== remote.name) set.name = remote.name;
    if ((!S || S.parent !== remote.parent) && c.parentId !== parentId && !(parentId && this.catSubtree(c.id).includes(parentId))) set.parentId = parentId;
    if (S && S.order !== remote.order && c.position === S.pos) set.position = remote.order;
    if (this.linkOnly) for (const k of Object.keys(set)) delete set[k as keyof typeof set];
    if (Object.keys(set).length) this.applied++;
    Object.assign(c, set, { todoistId: tid });
    c.tdState = json({ ...remote, pos: c.position });
    this.catByTid.set(tid, c.id);
    // Where this side differs, the next push sends it.
    const differs = c.name !== remote.name || (remote.kind === 'project' && c.parentId !== parentId);
    await this.db.update(categories).set({ ...set, todoistId: tid, tdState: c.tdState, ...(differs && c.tdDirty === 0 && { tdDirty: 1 }) })
      .where(eq(categories.id, c.id));
  }

  async pullProjects(list: TProject[], full: boolean) {
    for (const p of Run.parentsFirst(list, (x) => x.parent_id)) {
      if (p.inbox_project) continue;
      if (p.is_deleted || p.is_archived) {
        if (this.linkOnly) continue;
        const id = this.catByTid.get(p.id);
        if (id) await this.deleteCategoryLocal(id);
        continue;
      }
      const parentId = p.parent_id && p.parent_id !== this.inbox ? this.catByTid.get(p.parent_id) ?? null : null;
      await this.upsertCategory(p.id, { kind: 'project', name: (p.name || 'Untitled').slice(0, 200), parent: p.parent_id ?? null, order: p.child_order ?? 0, pos: 0 }, parentId, full);
    }
  }

  async pullSections(list: TSection[], full: boolean) {
    for (const s of list) {
      const tid = `section:${s.id}`;
      if (s.is_deleted || s.is_archived || s.project_id === this.inbox) {
        if (this.linkOnly) continue;
        // Sections in the Inbox aren't categories: their tasks are in the Inbox.
        const id = this.catByTid.get(tid);
        if (id) await this.deleteCategoryLocal(id);
        continue;
      }
      const parentId = this.catByTid.get(s.project_id);
      if (!parentId) continue;
      await this.upsertCategory(tid, { kind: 'section', name: (s.name || 'Untitled').slice(0, 200), parent: s.project_id, order: s.section_order ?? 0, pos: 0 }, parentId, full);
    }
  }

  async pullItems(list: TItem[], full: boolean) {
    const claimed = new Set<number>();
    for (const r of Run.parentsFirst(list, (x) => x.parent_id)) {
      let L = this.itemByTid.has(r.id) ? this.items.get(this.itemByTid.get(r.id)!) : undefined;
      if (r.is_deleted) {
        if (L && !this.linkOnly) {
          await deleteItems(this.db, this.user.id, [L.id], true);
          this.applied++;
          await this.load();
        }
        continue;
      }
      const remote: Omit<ItemState, 'pos'> = {
        title: (r.content || '(untitled)').slice(0, 500), desc: r.description ?? '', due: dueFromTd(r.due, this.tz), done: !!r.checked,
        loc: { p: r.project_id ?? null, s: r.section_id ?? null, par: r.parent_id ?? null }, order: r.child_order ?? 0,
      };
      const target = this.toLocal(remote.loc);
      const targetCat = target.categoryId === undefined ? null : target.categoryId;
      if (!L && full) {
        // First sync: an item already here with the same title in the same place is the same item.
        L = [...this.items.values()].find((i) => !i.todoistId && !i.doneAt && !claimed.has(i.id) && i.title === remote.title
          && i.parentId === target.parentId && (target.parentId || i.categoryId === targetCat));
        if (L) claimed.add(L.id);
      }
      const doneAt = remote.done ? new Date(r.completed_at ?? clock.now()) : null;
      if (!L && this.linkOnly) continue;
      if (!L) {
        const [res] = await this.db.insert(items).values({
          userId: this.user.id, parentId: target.parentId, categoryId: targetCat, title: remote.title,
          description: remote.desc.trim() ? remote.desc : null, position: remote.order,
          dueDate: remote.due?.d ?? null, dueTime: remote.due?.t ?? null, recurrence: remote.due?.r ?? null,
          doneAt, todoistId: r.id, tdState: json({ ...remote, pos: remote.order }),
        });
        const [row] = await this.db.select().from(items).where(eq(items.id, res.insertId));
        this.items.set(row!.id, row!);
        this.itemByTid.set(r.id, row!.id);
        this.applied++;
        continue;
      }
      const S = parse<ItemState>(L.tdState);
      // Both sides changed the same field: the newer change wins.
      const remoteNewer = !r.updated_at || new Date(r.updated_at).getTime() >= L.updatedAt.getTime();
      const take = (remoteChanged: boolean, localChanged: boolean) => remoteChanged && (!localChanged || remoteNewer);
      const set: Partial<Item> = {};
      const differs = {
        title: L.title !== remote.title,
        desc: (L.description ?? '') !== remote.desc,
        due: !dueEq(localDue(L), remote.due),
        done: !!L.doneAt !== remote.done,
        loc: !this.locMatches(L, remote.loc) && target.categoryId !== undefined,
      };
      if (differs.title && take(!S || S.title !== remote.title, !S || L.title !== S.title)) set.title = remote.title;
      if (differs.desc && take(!S || S.desc !== remote.desc, !S || (L.description ?? '') !== S.desc)) set.description = remote.desc.trim() ? remote.desc : null;
      if (differs.due && take(!S || !dueEq(S.due, remote.due), !S || !dueEq(localDue(L), S.due))) {
        Object.assign(set, { dueDate: remote.due?.d ?? null, dueTime: remote.due?.t ?? null, recurrence: remote.due?.r ?? null });
      }
      if (differs.done && take(!S || S.done !== remote.done, !S || !!L.doneAt !== S.done)) set.doneAt = doneAt;
      if (differs.loc && take(!S || JSON.stringify(S.loc) !== JSON.stringify(remote.loc), !S || !this.locMatches(L, S.loc))) {
        const sub = await this.itemSubtree(L.id);
        if (!target.parentId || !sub.includes(target.parentId)) Object.assign(set, { parentId: target.parentId, categoryId: targetCat });
      }
      if (S && S.order !== remote.order && L.position === S.pos) set.position = remote.order;
      if (this.linkOnly) for (const k of Object.keys(set)) delete set[k as keyof typeof set];

      const changed = Object.keys(set).length > 0;
      if (changed) this.applied++;
      Object.assign(L, set);
      L.tdState = json({ ...remote, pos: L.position });
      // Where this side won, the next push sends it.
      const stillDiffers = L.title !== remote.title || (L.description ?? '') !== remote.desc || !dueEq(localDue(L), remote.due)
        || !!L.doneAt !== remote.done || (!this.locMatches(L, remote.loc) && target.categoryId !== undefined);
      await this.db.update(items).set({
        ...set, ...(changed && { updatedAt: clock.now() }), todoistId: r.id, tdState: L.tdState,
        ...(stillDiffers && L.tdDirty === 0 && { tdDirty: 1 }),
      }).where(eq(items.id, L.id));
      this.itemByTid.set(r.id, L.id);
      if (set.categoryId !== undefined) {
        const sub = (await this.itemSubtree(L.id)).filter((x) => x !== L!.id);
        if (sub.length) await this.db.update(items).set({ categoryId: set.categoryId }).where(inArray(items.id, sub));
        for (const x of sub) { const it = this.items.get(x); if (it) it.categoryId = set.categoryId; }
      }
    }
  }

  async itemSubtree(id: number) {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const it of this.items.values()) if (it.parentId === out[i] && !out.includes(it.id)) out.push(it.id);
    return out;
  }

  async pullNotes(list: TNote[]) {
    if (!list.length) return;
    const tids = list.map((n) => n.id);
    const known = new Map((await this.db.select().from(comments)
      .where(and(eq(comments.userId, this.user.id), inArray(comments.todoistId, tids)))).map((c) => [c.todoistId!, c]));
    for (const n of list) {
      const C = known.get(n.id);
      if (n.is_deleted) {
        if (C && !this.linkOnly) {
          const fileRows = await this.db.select().from(files).where(eq(files.commentId, C.id));
          await this.db.delete(files).where(eq(files.commentId, C.id));
          await this.db.delete(comments).where(eq(comments.id, C.id));
          for (const f of fileRows) removeStored(this.user.id, f.storageKey);
          this.applied++;
        }
        continue;
      }
      const itemId = this.itemByTid.get(n.item_id);
      if (!itemId) continue;
      const state = json({ body: n.content ?? '' } satisfies ComState);
      if (!C && this.linkOnly) continue;
      if (!C) {
        const [r] = await this.db.insert(comments).values({
          itemId, userId: this.user.id, body: n.content ?? '', todoistId: n.id, tdState: state,
          ...(n.posted_at ? { createdAt: new Date(n.posted_at), updatedAt: new Date(n.posted_at) } : {}),
        });
        await this.downloadAttachment(n, r.insertId);
        this.applied++;
        continue;
      }
      const S = parse<ComState>(C.tdState);
      const set: Partial<Com> = {};
      if (!this.linkOnly && (!S || S.body !== n.content) && C.body !== n.content) { set.body = n.content ?? ''; set.updatedAt = clock.now(); this.applied++; }
      const differs = (set.body ?? C.body) !== (n.content ?? '');
      await this.db.update(comments).set({ ...set, tdState: state, ...(differs && C.tdDirty === 0 && { tdDirty: 1 }) }).where(eq(comments.id, C.id));
    }
  }

  async downloadAttachment(n: TNote, commentId: number) {
    const fa = n.file_attachment;
    if (!fa?.file_url) return;
    if ((fa.file_size ?? 0) > config.maxUploadBytes || !/^https:\/\//.test(fa.file_url)) return;
    try {
      const fr = await this.fetcher(fa.file_url, { headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(60_000) });
      if (!fr.ok) throw new Error(String(fr.status));
      const buf = Buffer.from(await fr.arrayBuffer());
      if (buf.length > config.maxUploadBytes) throw new Error('too large');
      fs.mkdirSync(fileDir(this.user.id), { recursive: true });
      const key = newStorageKey();
      fs.writeFileSync(filePath(this.user.id, key), buf);
      await this.db.insert(files).values({
        userId: this.user.id, commentId, name: (fa.file_name || 'file').slice(0, 255),
        mime: (fa.file_type || 'application/octet-stream').slice(0, 120), size: buf.length, storageKey: key,
      });
    } catch {
      this.errors.push(`Couldn't download “${fa.file_name ?? 'a file'}” from Todoist.`);
    }
  }

  /** Todoist's order numbers have gaps: number siblings 0..n again, and remember that as the synced place. */
  async renumber() {
    const uid = this.user.id;
    await this.db.execute(sql`
      UPDATE items i JOIN (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY coalesce(parent_id, 0), CASE WHEN parent_id IS NULL THEN coalesce(category_id, 0) ELSE 0 END ORDER BY position, id) - 1 AS pos
        FROM items WHERE user_id = ${uid}
      ) o ON o.id = i.id SET i.position = o.pos WHERE i.position <> o.pos`);
    await this.db.execute(sql`
      UPDATE categories c JOIN (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY coalesce(parent_id, 0) ORDER BY position, id) - 1 AS pos
        FROM categories WHERE user_id = ${uid}
      ) o ON o.id = c.id SET c.position = o.pos WHERE c.position <> o.pos`);
    await this.db.execute(sql`UPDATE items SET td_state = JSON_SET(td_state, '$.pos', position)
      WHERE user_id = ${uid} AND td_dirty = 0 AND td_state IS NOT NULL`);
    await this.db.execute(sql`UPDATE categories SET td_state = JSON_SET(td_state, '$.pos', position)
      WHERE user_id = ${uid} AND td_dirty = 0 AND td_state IS NOT NULL`);
  }
}

// ---- Entry points ----

export interface SyncResult { ran: boolean; applied: number; error?: string }

/** One sync for one person (push, then pull). Only one runs at a time per person, across processes. */
export async function syncUser(db: Db, userId: number, fetcher: Fetch): Promise<SyncResult> {
  const now = clock.now();
  const [lock] = await db.update(users).set({ tdLockUntil: new Date(now.getTime() + 5 * 60_000) })
    .where(and(eq(users.id, userId), or(isNull(users.tdLockUntil), lt(users.tdLockUntil, now))));
  if (!lock.affectedRows) return { ran: false, applied: 0 };
  try {
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    const token = unseal(user?.tdToken);
    if (!user || !token || user.tdStatus === 'off' || user.tdStatus === 'token') return { ran: false, applied: 0 };
    const run = new Run(db, user, token, fetcher);
    try {
      const dir = user.tdDirection;
      if (dir === 'to') {
        // Only doHub → Todoist: link once, then just send.
        if (!user.tdSyncToken) await run.pull({ linkOnly: true });
        await run.push();
      } else if (dir === 'from') {
        await run.pull();
      } else {
        if (!user.tdSyncToken) await run.pull(); // first sync: see what Todoist has before sending anything
        await run.push();
        await run.pull();
      }
      const error = run.errors[0]?.slice(0, 500) ?? null;
      await db.update(users).set({ tdStatus: 'ok', tdLastSyncAt: clock.now(), tdLastError: error }).where(eq(users.id, userId));
      return { ran: true, applied: run.applied, ...(error && { error }) };
    } catch (e) {
      const kind = e instanceof TodoistError ? e.kind : 'failed';
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      await db.update(users).set({ tdStatus: kind === 'token' ? 'token' : 'error', tdLastError: message }).where(eq(users.id, userId));
      return { ran: true, applied: run.applied, error: message };
    }
  } finally {
    await db.update(users).set({ tdLockUntil: null }).where(eq(users.id, userId));
  }
}

/** After a change here: sync soon (changes made in quick succession go in one sync). */
const timers = new Map<number, ReturnType<typeof setTimeout>>();
let autoSync = true;
/** Tests sync by hand. */
export function setAutoSync(on: boolean) { autoSync = on; }
export function kickSync(db: Db, userId: number, fetcher: Fetch, delayMs = 1500) {
  if (!autoSync) return;
  clearTimeout(timers.get(userId));
  timers.set(userId, setTimeout(() => {
    timers.delete(userId);
    syncUser(db, userId, fetcher).catch(() => undefined);
  }, delayMs));
}
export function cancelKicks() { for (const t of timers.values()) clearTimeout(t); timers.clear(); }

/** Things changed here and not yet in Todoist. */
export async function pendingCount(db: Db, userId: number): Promise<number> {
  const [a] = await db.select({ n: sql<number>`count(*)` }).from(items).where(and(eq(items.userId, userId), sql`${items.tdDirty} > 0`,
    or(isNotNull(items.todoistId), isNull(items.doneAt))));
  const [b] = await db.select({ n: sql<number>`count(*)` }).from(tdDeletes).where(eq(tdDeletes.userId, userId));
  return Number(a?.n ?? 0) + Number(b?.n ?? 0);
}
