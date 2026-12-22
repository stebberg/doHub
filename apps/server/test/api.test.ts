import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, loggedIn } from './helpers.js';



let ctx: Awaited<ReturnType<typeof setup>>;
let a: Awaited<ReturnType<typeof loggedIn>>;
let b: Awaited<ReturnType<typeof loggedIn>>;

beforeAll(async () => {
  ctx = await setup();
  a = await loggedIn(ctx.app, 'anna@example.com', 'anna');
  b = await loggedIn(ctx.app, 'bert@example.com', 'bert');
});
afterAll(async () => { await ctx.close(); });

const newItem = async (title: string, extra: Record<string, unknown> = {}) => (await a.post('/api/items', { title, ...extra })).body.item.id as number;
const newCat = async (name: string, parentId?: number) => (await a.post('/api/categories', { name, parentId })).body.id as number;

describe('login', () => {
  it('needs a foapps session and creates the user on the first visit', async () => {
    expect((await a.get('/api/me')).body.me).toMatchObject({ nickname: 'anna', expandedCategories: [] });
    const anon = await ctx.app.inject({ url: '/api/categories' });
    expect(anon.statusCode).toBe(401);
  });
});

describe('categories', () => {
  it('builds a tree, refuses to move a category into itself, and keeps order', async () => {
    const work = await newCat('Work 🛠️');
    const jira = await newCat('Jira', work);
    const home = await newCat('Home');
    expect((await a.post(`/api/categories/${work}/move`, { parentId: jira })).status).toBe(400);
    await a.post(`/api/categories/${home}/move`, { parentId: null, beforeId: work });
    const { categories } = (await a.get('/api/categories')).body;
    const top = categories.filter((c: any) => !c.parentId).sort((x: any, y: any) => x.position - y.position).map((c: any) => c.name);
    expect(top).toEqual(['Home', 'Work 🛠️']);
    expect(categories.find((c: any) => c.id === jira).parentId).toBe(work);
    // Someone else's category is invisible.
    expect((await b.patch(`/api/categories/${work}`, { name: 'x' })).status).toBe(404);
  });
});

describe('items', () => {
  it('lists the Inbox and a category, with subitems counted', async () => {
    const cat = await newCat('Lists');
    const top = await newItem('Plan trip', { categoryId: cat });
    await a.post('/api/items', { title: 'Book hotel', parentId: top });
    await a.post('/api/items', { title: 'Buy tickets', parentId: top });
    await newItem('Loose thought');
    const inbox = (await a.get('/api/items?category=inbox')).body.items.map((i: any) => i.title);
    expect(inbox).toEqual(['Loose thought']);
    const list = (await a.get(`/api/items?category=${cat}`)).body.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'Plan trip', subOpen: 2, subTotal: 2 });
    const detail = (await a.get(`/api/items/${top}`)).body.item;
    expect(detail.children.map((c: any) => c.title)).toEqual(['Book hotel', 'Buy tickets']);
    expect(detail.children[0].categoryId).toBe(cat);
  });

  it('asks before completing an item with open subitems, and can complete them all', async () => {
    const top = await newItem('Move house');
    const sub = (await a.post('/api/items', { title: 'Pack', parentId: top })).body.item.id;
    await a.post('/api/items', { title: 'Label boxes', parentId: sub });
    const ask = await a.post(`/api/items/${top}/complete`, {});
    expect(ask.status).toBe(409);
    expect(ask.body).toEqual({ error: 'open_subitems', count: 2 });
    expect((await a.post(`/api/items/${top}/complete`, { all: true })).body.completed).toBe(3);
    expect((await a.get(`/api/items/${sub}`)).body.item.done).toBe(true);
    // Reopening a subitem reopens its done parents.
    await a.post(`/api/items/${sub}/reopen`);
    expect((await a.get(`/api/items/${top}`)).body.item.done).toBe(false);
    const inbox = await a.get('/api/items?category=inbox&done=1');
    expect(inbox.body.items.some((i: any) => i.id === top)).toBe(false);
  });

  it('moves into a category with its subitems, under another item, and back to the top', async () => {
    const cat = await newCat('Target');
    const top = await newItem('Mover');
    const sub = (await a.post('/api/items', { title: 'Child', parentId: top })).body.item.id;
    await a.post(`/api/items/${top}/move`, { categoryId: cat });
    expect((await a.get(`/api/items/${sub}`)).body.item.categoryId).toBe(cat);
    const other = await newItem('Other', { categoryId: cat });
    expect((await a.post(`/api/items/${top}/move`, { parentId: sub })).status).toBe(400);
    await a.post(`/api/items/${other}/move`, { parentId: sub });
    const o = (await a.get(`/api/items/${other}`)).body.item;
    expect(o.ancestors.map((x: any) => x.title)).toEqual(['Mover', 'Child']);
    await a.post(`/api/items/${other}/move`, { toTop: true, beforeId: top });
    const list = (await a.get(`/api/items?category=${cat}`)).body.items.map((i: any) => i.title);
    expect(list).toEqual(['Other', 'Mover']);
    await a.put('/api/items/order', { ids: [top, other] });
    expect((await a.get(`/api/items?category=${cat}`)).body.items.map((i: any) => i.title)).toEqual(['Mover', 'Other']);
  });

  it('keeps custom field values when an item moves to another category', async () => {
    const jira = await newCat('Jira work');
    const sub = await newCat('Sprint', jira);
    const fieldId = (await a.post(`/api/categories/${jira}/fields`, { name: 'JiraNo' })).body.id;
    const item = await newItem('Fix login', { categoryId: sub });
    let d = (await a.get(`/api/items/${item}`)).body.item;
    expect(d.fields.map((f: any) => f.name)).toEqual(['JiraNo']);
    await a.patch(`/api/items/${item}`, { values: { [fieldId]: 'STEP-123' } });
    await a.post(`/api/items/${item}/move`, { categoryId: null });
    d = (await a.get(`/api/items/${item}`)).body.item;
    expect(d.fields).toEqual([expect.objectContaining({ name: 'JiraNo', value: 'STEP-123', foreign: true, categoryName: 'Jira work' })]);
    // Values can only be set on own fields.
    const other = (await b.post('/api/items', { title: 'b' })).body.item.id;
    expect((await b.patch(`/api/items/${other}`, { values: { [fieldId]: 'x' } })).status).toBe(400);
  });

  it('shows Today (incl. overdue) and Upcoming with where items live, and searches', async () => {
    const cat = await newCat('Dated');
    await newItem('Overdue thing', { categoryId: cat, dueDate: '2026-01-01' });
    await newItem('Today thing', { dueDate: '2026-12-09' });
    await newItem('Later thing', { dueDate: '2027-02-01' });
    const today = (await a.get('/api/items/dated?view=today&today=2026-12-09')).body.items;
    expect(today.map((i: any) => i.title)).toEqual(['Overdue thing', 'Today thing']);
    expect(today[0].path).toBe('Dated');
    expect(today[1].path).toBe('Inbox');
    const up = (await a.get('/api/items/dated?view=upcoming&today=2026-12-09')).body.items;
    expect(up.map((i: any) => i.title)).toEqual(['Later thing']);
    const sum = (await a.get('/api/today?today=2026-12-09')).body;
    expect(sum).toMatchObject({ count: 2, summary: '2 tasks due, 1 overdue', path: '/today' });
    expect(sum.items.map((i: any) => i.title)).toEqual(['Overdue thing', 'Today thing']);
    expect(sum.items[0].detail).toMatch(/^Overdue · /);
    expect(sum.items[1].path).toMatch(/^\/i\/\d+$/);
    expect((await b.get('/api/today?today=2026-12-09')).body).toMatchObject({ count: 0, summary: 'Nothing due today', items: [] });
    const hits = (await a.get('/api/items/search?q=thing%20later')).body.items;
    expect(hits.map((i: any) => i.title)).toEqual(['Later thing']);
    expect((await b.get('/api/items/search?q=thing')).body.items).toEqual([]);
  });
});

describe('comments and files', () => {
  it('stores files on items and comments, serves them only to their owner, and cleans up', async () => {
    const item = await newItem('With files');
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const up = await a.upload('/api/files', { itemId: String(item), width: '800', height: '600' }, [
      { name: 'file', filename: 'skärmbild.png', type: 'image/png', data: png },
      { name: 'thumb', filename: 'thumb.jpg', type: 'image/jpeg', data: jpg },
    ]);
    expect(up.status).toBe(200);
    expect(up.body.file).toMatchObject({ name: 'skärmbild.png', isImage: true, hasThumb: true, width: 800, size: png.length });
    const fid = up.body.file.id;
    const get = await a.raw(`/api/files/${fid}`);
    expect(get.headers['content-type']).toBe('image/png');
    expect(get.rawPayload.equals(png)).toBe(true);
    expect((await a.raw(`/api/files/${fid}/thumb`)).rawPayload.equals(jpg)).toBe(true);
    expect((await b.raw(`/api/files/${fid}`)).statusCode).toBe(404);

    const html = await a.upload('/api/files', { itemId: String(item) }, [{ name: 'file', filename: 'x.html', type: 'text/html', data: Buffer.from('<script>') }]);
    const h = await a.raw(`/api/files/${html.body.file.id}`);
    expect(h.headers['content-type']).toBe('application/octet-stream');
    expect(h.headers['content-disposition']).toMatch(/^attachment/);
    expect((await b.upload('/api/files', { itemId: String(item) }, [{ name: 'file', filename: 'a.txt', type: 'text/plain', data: Buffer.from('a') }])).status).toBe(404);

    const comment = (await a.post(`/api/items/${item}/comments`, { body: 'See **this**' })).body.id;
    await a.upload('/api/files', { commentId: String(comment) }, [{ name: 'file', filename: 'log.txt', type: 'text/plain', data: Buffer.from('log') }]);
    const d = (await a.get(`/api/items/${item}`)).body.item;
    expect(d.files).toHaveLength(2);
    expect(d.comments).toEqual([expect.objectContaining({ body: 'See **this**', files: [expect.objectContaining({ name: 'log.txt' })] })]);
    expect((await a.get('/api/items?category=inbox')).body.items.find((i: any) => i.id === item)).toMatchObject({ fileCount: 2, commentCount: 1 });

    const dir = path.join(process.env.DATA_DIR!, 'files', String((await a.get('/api/me')).body.me.id));
    expect(fs.readdirSync(dir).length).toBeGreaterThanOrEqual(4);
    await a.del(`/api/items/${item}`);
    await new Promise((r) => setTimeout(r, 100));
    expect((await a.raw(`/api/files/${fid}`)).statusCode).toBe(404);
  });

  it('deleting a category removes its subcategories, items and fields', async () => {
    const top = await newCat('Doomed');
    const child = await newCat('Doomed child', top);
    await a.post(`/api/categories/${child}/fields`, { name: 'Ref', type: 'select', options: ['A', 'B'] });
    const it1 = await newItem('In child', { categoryId: child });
    await a.post('/api/items', { title: 'Sub', parentId: it1 });
    expect((await a.get(`/api/categories/${top}/usage`)).body).toEqual({ categories: 1, items: 2 });
    await a.del(`/api/categories/${top}`);
    expect((await a.get(`/api/items/${it1}`)).status).toBe(404);
    expect((await a.get('/api/categories')).body.categories.some((c: any) => c.id === child)).toBe(false);
  });
});
