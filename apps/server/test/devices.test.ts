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

/** The Windows app: no cookies, only its token. */
const app = (token?: string) => async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) => {
  const res = await ctx.app.inject({
    method, url, payload: payload as any,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-dohub-app': '1.0.0' },
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};

async function pair(name = 'WORK-PC') {
  const call = app();
  const start = (await call('POST', '/api/device/pair/start', { name })).body;
  expect(start.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  expect(start.url).toContain(`/pair?code=${start.code}`);
  expect((await call('POST', '/api/device/pair/finish', { pairingId: start.pairingId })).body).toEqual({ status: 'pending' });
  // Typed by hand, in lower case and without the dash.
  const typed = start.code.replace('-', ' ').toLowerCase();
  expect((await a.get(`/api/pair?code=${encodeURIComponent(typed)}`)).body).toEqual({ deviceName: name });
  expect((await a.post('/api/pair/approve', { code: typed })).status).toBe(200);
  const fin = (await call('POST', '/api/device/pair/finish', { pairingId: start.pairingId })).body;
  expect(fin).toMatchObject({ status: 'approved', account: { nickname: 'anna' } });
  // The pairing is used up.
  expect((await call('POST', '/api/device/pair/finish', { pairingId: start.pairingId })).body).toEqual({ status: 'expired' });
  return fin.token as string;
}

describe('pairing the Windows app', () => {
  it('signs the app in with a code approved on the web page, and the token works like the cookie', async () => {
    const token = await pair();
    expect(token).toMatch(/^dod_/);
    const call = app(token);
    expect((await call('GET', '/api/me')).body.me).toMatchObject({ nickname: 'anna' });
    const created = await call('POST', '/api/items', { title: 'From the app' });
    expect(created.status).toBe(200);
    expect((await a.get('/api/items')).body.items.map((i: any) => i.title)).toContain('From the app');
    const { devices } = (await a.get('/api/devices')).body;
    expect(devices).toEqual([expect.objectContaining({ name: 'WORK-PC', appVersion: '1.0.0', current: false })]);
    expect((await call('GET', '/api/devices')).body.devices[0].current).toBe(true);
    // A device may not approve other devices.
    expect((await call('POST', '/api/pair/approve', { code: 'ABCD-EFGH' })).status).toBe(403);
  });

  it('refuses wrong codes, someone else removing the device, and a removed device', async () => {
    expect((await a.post('/api/pair/approve', { code: 'ZZZZ-ZZZZ' })).status).toBe(404);
    expect((await app('dod_nope')('GET', '/api/categories')).status).toBe(401);
    const token = await pair('LAPTOP');
    const id = (await a.get('/api/devices')).body.devices.find((d: any) => d.name === 'LAPTOP').id;
    expect((await b.del(`/api/devices/${id}`)).status).toBe(404);
    expect((await a.del(`/api/devices/${id}`)).status).toBe(200);
    expect((await app(token)('GET', '/api/me')).body.me).toBeNull();
  });

  it('stops working when the account loses doHub, and the app can sign itself out', async () => {
    const token = await pair('HOME-PC');
    await ctx.fo.denyApps(['do']);
    expect((await app(token)('GET', '/api/categories')).body).toEqual({ error: 'no_access' });
    await ctx.fo.grantApp('anna@example.com', 'do');
    expect((await app(token)('GET', '/api/categories')).status).toBe(200);
    expect((await app(token)('DELETE', '/api/device')).status).toBe(200);
    expect((await app(token)('GET', '/api/categories')).status).toBe(401);
    await ctx.fo.pool.query("INSERT INTO access_group_apps (group_id, app) VALUES (1, 'do')");
    ctx.fo.foapps.clearCache();
  });
});

describe('import', () => {
  it('brings a ticket in once, on top of the chosen list, with its comments', async () => {
    const token = await pair('JIRA-PC');
    const call = app(token);
    const cat = (await a.post('/api/categories', { name: 'Jira' })).body.id;
    await a.post('/api/items', { title: 'Older', categoryId: cat });
    const key = 'jira:https://jira.example.com:ABC-1';
    expect((await call('POST', '/api/import/known', { keys: [key, 'other'] })).body).toEqual({ known: [] });
    const first = (await call('POST', '/api/import', {
      key, title: 'ABC-1 Printer is on fire', description: '## Info\nIt burns', categoryId: cat, comments: ['**Bo**: still burning'],
    })).body;
    expect(first.status).toBe('created');
    const again = (await call('POST', '/api/import', { key, title: 'changed', categoryId: cat })).body;
    expect(again).toEqual({ status: 'exists', itemId: first.itemId });
    const list = (await a.get(`/api/items?category=${cat}`)).body.items;
    expect(list.map((i: any) => i.title)).toEqual(['ABC-1 Printer is on fire', 'Older']);
    const { item } = (await a.get(`/api/items/${first.itemId}`)).body;
    expect(item.description).toContain('It burns');
    expect(item.comments.map((c: any) => c.body)).toEqual(['**Bo**: still burning']);
    expect((await call('POST', '/api/import/known', { keys: [key, 'other'] })).body).toEqual({ known: [key] });
    // Deleted in doHub: still known, so it doesn't come back.
    await a.del(`/api/items/${first.itemId}`);
    expect((await call('POST', '/api/import', { key, title: 'again' })).body.status).toBe('exists');
    // Someone else's list is refused.
    const bertCat = (await b.post('/api/categories', { name: 'Mine' })).body.id;
    expect((await call('POST', '/api/import', { key: 'jira:x:2', title: 'x', categoryId: bertCat })).status).toBe(404);
  });
});
