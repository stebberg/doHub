import { config } from '../src/config.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { setup, loggedIn } from './helpers.js';
import { FakeTodoist } from './fakeTodoist.js';
import { setAutoSync } from '../src/lib/sync.js';
import { users } from '../src/db/schema.js';
import { clock } from '../src/lib/clock.js';

let ctx: Awaited<ReturnType<typeof setup>>;
let td: FakeTodoist;
const fetcher = (url: string, init: RequestInit) => td.fetch(url, init);

beforeAll(async () => { setAutoSync(false); ctx = await setup({ fetch: fetcher }); });
afterAll(async () => { await ctx.close(); });

type C = Awaited<ReturnType<typeof loggedIn>>;
let n = 0;
/** A fresh person and a fresh Todoist for each test. */
async function person(): Promise<C> { n++; return loggedIn(ctx.app, `sync${n}@example.com`, `sync${n}`); }
const sync = async (c: C) => {
  const r = await c.post('/api/integrations/todoist/sync?force=1');
  expect(r.status).toBe(200);
  return r.body;
};
const inbox = async (c: C) => (await c.get('/api/items?category=inbox')).body.items as any[];
const cats = async (c: C) => (await c.get('/api/categories')).body.categories as any[];
const itemNamed = async (c: C, title: string) => {
  const r = await c.get(`/api/items/search?q=${encodeURIComponent(title)}&done=1`);
  const hit = (r.body.items as any[]).find((i) => i.title === title);
  return hit ? (await c.get(`/api/items/${hit.id}`)).body.item : undefined;
};

beforeEach(() => { td = new FakeTodoist(); clock.reset(); });

describe('Todoist two-way sync', () => {
  it('connects: brings Todoist in, matches what exists, and sends what is only here', async () => {
    const work = td.project('Work');
    const fe = td.section(work.id, 'Frontend');
    td.item('Call the bank', { due: { date: '2026-12-10T14:30:00', is_recurring: false } });
    const release = td.item('Release', { project_id: work.id, due: { date: '2026-12-11' } });
    td.item('Write notes', { project_id: work.id, parent_id: release.id });
    td.item('Fix CSS', { project_id: work.id, section_id: fe.id });
    td.item('Water plants', { due: { date: '2026-12-12', string: 'every week', is_recurring: true, lang: 'en' } });
    td.note(release.id, 'Ship it **soon**');

    const c = await person();
    const home = (await c.post('/api/categories', { name: 'Home' })).body.id;
    await c.post('/api/categories', { name: 'Work' }); // same name as the Todoist project: linked, not doubled
    await c.post('/api/items', { title: 'Local only' });
    await c.post('/api/items', { title: 'Fix the door', categoryId: home });

    expect((await c.post('/api/integrations/todoist', { token: 'wrong-token-1234' })).body.error).toBe('todoist_token');
    const con = await c.post('/api/integrations/todoist', { token: td.token });
    expect(con.body.todoist.status).toBe('ok');
    await sync(c);

    const cs = await cats(c);
    expect(cs.filter((x) => x.name === 'Work')).toHaveLength(1);
    const w = cs.find((x) => x.name === 'Work');
    expect(cs.find((x) => x.name === 'Frontend').parentId).toBe(w.id);

    const bank = await itemNamed(c, 'Call the bank');
    expect([bank.categoryId, bank.dueDate, bank.dueTime]).toEqual([null, '2026-12-10', '14:30']);
    const rel = await itemNamed(c, 'Release');
    expect(rel.categoryId).toBe(w.id);
    expect(rel.children.map((x: any) => x.title)).toEqual(['Write notes']);
    expect(rel.comments[0].body).toBe('Ship it **soon**');
    expect((await itemNamed(c, 'Water plants')).recurrence).toBe('every week');
    expect((await itemNamed(c, 'Fix CSS')).categoryId).toBe(cs.find((x) => x.name === 'Frontend').id);

    // Sent to Todoist: the local item (Inbox), the Home project and its item.
    expect(td.byContent('Local only')?.project_id).toBe('inbox');
    const hp = td.projectByName('Home')!;
    expect(td.byContent('Fix the door')?.project_id).toBe(hp.id);
    expect([...td.projects.values()].filter((p) => p.name === 'Work')).toHaveLength(1);

    const st = (await c.get('/api/integrations')).body;
    expect(st.todoist).toMatchObject({ status: 'ok', pending: 0, lastError: null });

    // A second sync changes nothing.
    const before = td.commandsSeen.length;
    expect((await sync(c)).applied).toBe(0);
    expect(td.commandsSeen.length).toBe(before);
  });

  it('sends changes made here: fields, time, moves, completion, subitems, comments, deletes', async () => {
    const work = td.project('Work');
    const a = td.item('Alpha');
    td.item('Beta');
    const c = await person();
    await c.post('/api/integrations/todoist', { token: td.token });
    await sync(c);
    const alpha = await itemNamed(c, 'Alpha');
    const beta = await itemNamed(c, 'Beta');
    const w = (await cats(c)).find((x) => x.name === 'Work');

    await c.patch(`/api/items/${alpha.id}`, { title: 'Alpha 2', description: 'More *text*', dueDate: '2026-12-20', dueTime: '09:15' });
    await c.post(`/api/items/${beta.id}/move`, { categoryId: w.id });
    const sub = (await c.post('/api/items', { title: 'Alpha step', parentId: alpha.id })).body.item;
    await c.post(`/api/items/${alpha.id}/comments`, { body: 'A comment' });
    await sync(c);

    expect(td.items.get(a.id)).toMatchObject({ content: 'Alpha 2', description: 'More *text*', due: { date: '2026-12-20T09:15:00' } });
    expect(td.byContent('Beta')?.project_id).toBe(work.id);
    expect(td.byContent('Alpha step')?.parent_id).toBe(a.id);
    expect([...td.notes.values()].some((x) => x.item_id === a.id && x.content === 'A comment')).toBe(true);

    await c.post(`/api/items/${alpha.id}/complete`, { all: true });
    await sync(c);
    expect(td.items.get(a.id)?.checked).toBe(true);
    expect(td.byContent('Alpha step')?.checked).toBe(true);

    await c.post(`/api/items/${alpha.id}/reopen`);
    await sync(c);
    expect(td.items.get(a.id)?.checked).toBe(false);

    await c.del(`/api/items/${sub.id}`);
    await c.del(`/api/categories/${w.id}`);
    await sync(c);
    expect(td.byContent('Alpha step')).toBeUndefined();
    expect(td.projectByName('Work')).toBeUndefined();
    expect((await c.get('/api/integrations')).body.todoist.pending).toBe(0);
  });

  it('takes changes made in Todoist, field by field, and deletes', async () => {
    const work = td.project('Work');
    const t = td.item('Task', { description: 'old' });
    const gone = td.item('Gone soon');
    const c = await person();
    await c.post('/api/integrations/todoist', { token: td.token });
    await sync(c);
    const task = await itemNamed(c, 'Task');

    // Here: the title. There: the description and the project.
    await c.patch(`/api/items/${task.id}`, { title: 'Task (here)' });
    td.put(td.items, { id: t.id, description: 'new from Todoist', project_id: work.id, due: { date: '2026-12-24T18:00:00Z' } });
    td.put(td.items, { id: gone.id, is_deleted: true });
    td.item('New in Todoist', { project_id: work.id });
    td.put(td.projects, { id: work.id, name: 'Job' });
    const r = await sync(c);
    expect(r.applied).toBeGreaterThan(0);

    const after = await itemNamed(c, 'Task (here)');
    expect(after.description).toBe('new from Todoist');
    expect(after.categoryId).toBe((await cats(c)).find((x) => x.name === 'Job').id);
    // 18:00 UTC is 19:00 in Stockholm (the person's zone, taken from Todoist).
    expect([after.dueDate, after.dueTime]).toEqual(['2026-12-24', '19:00']);
    expect(td.items.get(t.id)?.content).toBe('Task (here)');
    expect(await itemNamed(c, 'Gone soon')).toBeUndefined();
    expect(await itemNamed(c, 'New in Todoist')).toBeDefined();
  });

  it('completing a repeating item moves it to the next date instead', async () => {
    const w = td.item('Weekly review', { due: { date: '2026-12-11', string: 'every friday', is_recurring: true, lang: 'en' } });
    const c = await person();
    await c.post('/api/integrations/todoist', { token: td.token });
    await sync(c);
    const it = await itemNamed(c, 'Weekly review');
    await c.post(`/api/items/${it.id}/complete`, {});
    await sync(c);
    expect(td.commandsSeen.some((x) => x.type === 'item_close' && x.args.id === w.id)).toBe(true);
    const after = await itemNamed(c, 'Weekly review');
    expect([after.done, after.dueDate, after.recurrence]).toEqual([false, '2026-12-18', 'every friday']);

    // Changing the date keeps the repeat.
    await c.patch(`/api/items/${it.id}`, { dueDate: '2026-12-19' });
    await sync(c);
    expect(td.items.get(w.id)?.due).toMatchObject({ date: '2026-12-19', string: 'every friday', is_recurring: true });
  });

  it('keeps order in step', async () => {
    const ids = ['One', 'Two', 'Three'].map((t, i) => td.item(t, { child_order: i + 1 }).id);
    const c = await person();
    await c.post('/api/integrations/todoist', { token: td.token });
    await sync(c);
    expect((await inbox(c)).map((x) => x.title)).toEqual(['One', 'Two', 'Three']);
    const rows = await inbox(c);
    await c.put('/api/items/order', { ids: [rows[2].id, rows[0].id, rows[1].id] });
    await sync(c);
    const order = (id: string) => td.items.get(id)!.child_order;
    expect(order(ids[2]!) < order(ids[0]!) && order(ids[0]!) < order(ids[1]!)).toBe(true);
  });

  it('stops on a refused token and survives Todoist being down', async () => {
    td.item('Something');
    const c = await person();
    await c.post('/api/integrations/todoist', { token: td.token });
    await sync(c);
    const it = await itemNamed(c, 'Something');
    await c.patch(`/api/items/${it.id}`, { title: 'Changed while down' });
    td.fail = 'down';
    await sync(c);
    expect((await c.get('/api/integrations')).body.todoist).toMatchObject({ status: 'error', pending: 1 });
    td.fail = 'none';
    await sync(c);
    expect(td.byContent('Changed while down')).toBeDefined();
    td.token = 'rotated-token-999999';
    await sync(c);
    expect((await c.get('/api/integrations')).body.todoist.status).toBe('token');
    await c.del('/api/integrations/todoist');
    expect((await c.get('/api/integrations')).body.todoist.status).toBe('off');
  });
});

describe('one-way sync', () => {
  it('only from Todoist: takes Todoist changes, sends nothing back', async () => {
    const t = td.item('From there');
    const c = await person();
    await c.post('/api/integrations/todoist', { token: td.token, direction: 'from' });
    await c.post('/api/items', { title: 'Only here' });
    await sync(c);
    const it = await itemNamed(c, 'From there');
    expect(it).toBeDefined();
    await c.patch(`/api/items/${it.id}`, { title: 'Renamed here' });
    await c.del(`/api/items/${(await itemNamed(c, 'Only here')).id}`);
    td.put(td.items, { id: t.id, description: 'from Todoist' });
    await sync(c);
    expect(td.commandsSeen).toHaveLength(0);
    expect(td.byContent('From there')).toBeDefined();
    expect((await itemNamed(c, 'Renamed here')).description).toBe('from Todoist');
    expect((await c.get('/api/integrations')).body.todoist).toMatchObject({ direction: 'from', pending: 0 });

    // Turning on both ways sends what changed here meanwhile.
    await c.patch('/api/integrations/todoist', { direction: 'both' });
    await sync(c);
    expect(td.items.get(t.id)?.content).toBe('Renamed here');
  });

  it('only to Todoist: sends changes, links what exists, takes nothing in', async () => {
    const work = td.project('Work');
    const t = td.item('Shared task', { project_id: work.id });
    td.item('Only in Todoist');
    const c = await person();
    const w = (await c.post('/api/categories', { name: 'Work' })).body.id;
    const mine = (await c.post('/api/items', { title: 'Shared task', categoryId: w })).body.item;
    await c.post('/api/integrations/todoist', { token: td.token, direction: 'to' });
    await sync(c);
    expect(await itemNamed(c, 'Only in Todoist')).toBeUndefined();
    expect([...td.items.values()].filter((i) => i.content === 'Shared task' && !i.is_deleted)).toHaveLength(1);
    expect([...td.projects.values()].filter((p) => p.name === 'Work' && !p.is_deleted)).toHaveLength(1);

    td.put(td.items, { id: t.id, description: 'changed in Todoist' });
    await c.patch(`/api/items/${mine.id}`, { title: 'Shared task 2', dueDate: '2026-12-30' });
    await sync(c);
    expect(td.items.get(t.id)).toMatchObject({ content: 'Shared task 2', due: { date: '2026-12-30' } });
    expect((await itemNamed(c, 'Shared task 2')).description).toBeNull();
  });
});

describe('cron and Pushover', () => {
  it('needs the secret, syncs, and sends reminders and the morning summary once', async () => {
    const c = await person();
    expect((await ctx.app.inject({ method: 'POST', url: '/api/cron/tick' })).statusCode).toBe(404);
    expect((await c.put('/api/integrations/pushover', { user: 'u'.repeat(30), token: 'a'.repeat(30) })).status).toBe(200);
    await c.patch('/api/me', { timezone: 'Europe/Stockholm' });
    await c.patch('/api/integrations/notify', { morning: '07:30', due: true, before: 0 });

    // 2026-12-09 08:00 in Stockholm = 07:00 UTC.
    clock.advance(new Date('2026-12-09T07:00:00Z').getTime() - Date.now());
    await c.post('/api/items', { title: 'Standup', dueDate: '2026-12-09', dueTime: '08:00' });
    await c.post('/api/items', { title: 'Later today', dueDate: '2026-12-09', dueTime: '15:00' });
    await c.post('/api/items', { title: 'Overdue thing', dueDate: '2026-12-01' });

    const tick = () => ctx.app.inject({ method: 'POST', url: '/api/cron/tick', headers: { 'x-cron-secret': 'test-cron-secret' } });
    config.hubSecret = 'hub-secret-for-tests';
    try {
      expect((await tick()).statusCode).toBe(200);
    } finally {
      config.hubSecret = '';
    }
    // The foapps iPhone app gets the same, through foapps.com.
    expect(td.app.map((n) => n.title)).toEqual(expect.arrayContaining(['Standup', expect.stringMatching(/^Today: 3 items/)]));
    expect(td.app.find((n) => n.title === 'Standup')).toMatchObject({ hub: 'do', path: expect.stringMatching(/^\/i\/\d+$/), collapseId: expect.stringMatching(/^item-/) });
    expect(td.app.find((n) => n.title.startsWith('Today'))).toMatchObject({ path: '/today', collapseId: 'morning' });
    const titles = td.pushover.map((m) => m.title);
    expect(titles).toContain('Standup');
    expect(titles).not.toContain('Later today');
    const summary = td.pushover.find((m) => m.title.startsWith('Today: 3 items'));
    expect(summary?.message).toContain('08:00 Standup');
    expect(summary?.title).toContain('1 overdue');

    const count = td.pushover.length;
    await tick();
    expect(td.pushover.length).toBe(count);
    clock.advance(7 * 3600_000); // 15:00
    await tick();
    expect(td.pushover.map((m) => m.title)).toContain('Later today');
    expect((await c.post('/api/integrations/pushover/test')).status).toBe(200);
  });
});
