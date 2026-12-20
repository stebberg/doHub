import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, client } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

describe('who may use doHub (decided on foapps.com)', () => {
  it('an account without the right gets no_access; admins and accounts given the app get in', async () => {
    await ctx.fo.denyApps(['do']);
    const c = client(ctx.app);
    c.jar.set('fo_session', await ctx.fo.login('nope@example.com', 'nope'));
    expect(await c.get('/api/me')).toMatchObject({ status: 403, body: { error: 'no_access' } });

    const boss = client(ctx.app);
    boss.jar.set('fo_session', await ctx.fo.login('boss@example.com', 'boss'));
    await ctx.fo.pool.query("UPDATE users SET is_admin = 1 WHERE email = 'boss@example.com'");
    ctx.fo.foapps.clearCache();
    expect((await boss.get('/api/me')).status).toBe(200);

    await ctx.fo.grantApp('nope@example.com', 'do');
    expect((await c.get('/api/me')).status).toBe(200);
  });
});
