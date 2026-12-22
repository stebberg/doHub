import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { notifySchema, pushoverSchema, todoistConnectSchema, todoistSettingsSchema, type Integrations, type TodoistDirection } from '@dohub/shared';
import type { AppContext } from '../app.js';
import { categories, comments, items, tdDeletes, users } from '../db/schema.js';
import { requireUser, type User } from '../lib/auth.js';
import { ApiError } from '../lib/errors.js';
import { config } from '../config.js';
import { clock } from '../lib/clock.js';
import { seal, unseal } from '../lib/secrets.js';
import { DEFAULT_TZ } from '../lib/time.js';
import { todoistSync, TodoistError, type Fetch } from '../lib/todoist.js';
import { kickSync, pendingCount, syncUser } from '../lib/sync.js';
import { sendPushover, validatePushover } from '../lib/pushover.js';
import { notifyUser } from '../lib/notify.js';

const syncing = (u: User) => !!u.tdLockUntil && u.tdLockUntil.getTime() > clock.now().getTime();

async function integrations(app: AppContext, userId: number): Promise<Integrations> {
  const [u] = await app.db.select().from(users).where(eq(users.id, userId));
  return {
    timezone: u!.timezone ?? DEFAULT_TZ,
    todoist: {
      status: u!.tdStatus, direction: u!.tdDirection as TodoistDirection, lastSyncAt: u!.tdLastSyncAt?.toISOString() ?? null, lastError: u!.tdLastError,
      pending: u!.tdStatus === 'off' || u!.tdDirection === 'from' ? 0 : await pendingCount(app.db, userId), syncing: syncing(u!),
    },
    pushover: { configured: !!u!.poUser && !!u!.poToken, morning: u!.notifyMorning, due: u!.notifyDue, before: u!.notifyBefore },
  };
}

const secretOk = (given: unknown) => {
  if (!config.cronSecret || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(config.cronSecret);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Todoist two-way sync, Pushover notifications, and the every-minute cron tick that drives both. */
export async function integrationRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const fetcher: Fetch = ctx.fetch ?? ((url, init) => fetch(url, init));

  app.get('/integrations', async (req) => integrations(ctx, requireUser(req).id));

  /** Connect with a personal API token (Todoist → Settings → Integrations → Developer). */
  app.post('/integrations/todoist', {
    config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: (req) => String(req.user?.id ?? req.ip) } },
  }, async (req) => {
    const user = requireUser(req);
    const { token, direction } = todoistConnectSchema.parse(req.body);
    let inbox: string | undefined;
    try {
      const r = await todoistSync(fetcher, token, { sync_token: '*', resource_types: JSON.stringify(['user']) });
      inbox = r.user?.inbox_project_id;
    } catch (e) {
      const kind = e instanceof TodoistError ? e.kind : 'failed';
      throw new ApiError(kind === 'token' ? 400 : kind === 'rate' ? 429 : 502,
        kind === 'token' ? 'todoist_token' : kind === 'rate' ? 'todoist_rate_limited' : kind === 'unreachable' ? 'todoist_unreachable' : 'todoist_failed');
    }
    await db.update(users).set({
      tdToken: seal(token), tdStatus: 'ok', tdSyncToken: null, ...(direction && { tdDirection: direction }), tdInboxId: inbox ?? null, tdLastError: null, tdLockUntil: null,
    }).where(eq(users.id, user.id));
    // Everything here that isn't in Todoist yet goes there (open items only; done ones stay here).
    await db.update(categories).set({ tdDirty: sql`td_dirty + 1` }).where(and(eq(categories.userId, user.id), isNull(categories.todoistId)));
    await db.update(items).set({ tdDirty: sql`td_dirty + 1` }).where(and(eq(items.userId, user.id), isNull(items.todoistId), isNull(items.doneAt)));
    await db.update(comments).set({ tdDirty: sql`td_dirty + 1` }).where(and(eq(comments.userId, user.id), isNull(comments.todoistId)));
    kickSync(db, user.id, fetcher, 0);
    return integrations(ctx, user.id);
  });

  /**
   * Which way to sync. Switching on a direction that was off catches up: changes made here while only
   * pulling are sent, Todoist's changes while only pushing come in (deletes made here meanwhile are not sent).
   */
  app.patch('/integrations/todoist', async (req) => {
    const user = requireUser(req);
    const { direction } = todoistSettingsSchema.parse(req.body);
    await db.update(users).set({ tdDirection: direction }).where(eq(users.id, user.id));
    if (user.tdStatus === 'ok' || user.tdStatus === 'error') kickSync(db, user.id, fetcher, 0);
    return integrations(ctx, user.id);
  });

  /** Stops syncing. Everything stays here, still linked: connecting again continues where it was. */
  app.delete('/integrations/todoist', async (req) => {
    const user = requireUser(req);
    await db.update(users).set({ tdToken: null, tdStatus: 'off', tdSyncToken: null, tdLastError: null }).where(eq(users.id, user.id));
    await db.delete(tdDeletes).where(eq(tdDeletes.userId, user.id));
    return integrations(ctx, user.id);
  });

  /** Sync now (the web app asks on load, when it gets focus and every minute while open). */
  app.post<{ Querystring: { force?: string } }>('/integrations/todoist/sync', async (req) => {
    const user = requireUser(req);
    if (user.tdStatus === 'off' || user.tdStatus === 'token') return { applied: 0, status: user.tdStatus };
    const recent = user.tdLastSyncAt && clock.now().getTime() - user.tdLastSyncAt.getTime() < 10_000;
    if (recent && req.query.force !== '1') return { applied: 0, status: user.tdStatus };
    const r = await syncUser(db, user.id, fetcher);
    return { applied: r.applied, status: r.error ? 'error' : 'ok' };
  });

  app.put('/integrations/pushover', async (req) => {
    const user = requireUser(req);
    const { user: key, token } = pushoverSchema.parse(req.body);
    const v = await validatePushover(fetcher, token, key);
    if (!v.ok) throw new ApiError(400, 'pushover_keys');
    await db.update(users).set({ poUser: seal(key), poToken: seal(token) }).where(eq(users.id, user.id));
    return integrations(ctx, user.id);
  });

  app.delete('/integrations/pushover', async (req) => {
    const user = requireUser(req);
    await db.update(users).set({ poUser: null, poToken: null }).where(eq(users.id, user.id));
    return integrations(ctx, user.id);
  });

  app.post('/integrations/pushover/test', {
    config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: (req) => String(req.user?.id ?? req.ip) } },
  }, async (req) => {
    const user = requireUser(req);
    const token = unseal(user.poToken);
    const key = unseal(user.poUser);
    if (!token || !key) throw new ApiError(400, 'pushover_keys');
    const r = await sendPushover(fetcher, token, key, { title: 'doHub', message: 'Notifications work. ✓', url: `${config.appUrl}/today`, urlTitle: 'Open Today' });
    if (!r.ok) throw new ApiError(502, 'pushover_failed');
    return { ok: true };
  });

  app.patch('/integrations/notify', async (req) => {
    const user = requireUser(req);
    const input = notifySchema.parse(req.body);
    await db.update(users).set({
      ...(input.morning !== undefined && { notifyMorning: input.morning }),
      ...(input.due !== undefined && { notifyDue: input.due }),
      ...(input.before !== undefined && { notifyBefore: input.before }),
    }).where(eq(users.id, user.id));
    return integrations(ctx, user.id);
  });

  /**
   * Called every minute by cron on the server (with the CRON_SECRET from .env):
   * syncs everyone connected to Todoist, then sends due notifications.
   */
  app.post('/cron/tick', async (req, reply) => {
    if (!secretOk(req.headers['x-cron-secret'])) return reply.status(404).send({ error: 'not_found' });
    const started = Date.now();
    const out = { synced: 0, notified: 0, errors: 0 };
    const connected = await db.select({ id: users.id }).from(users).where(and(inArray(users.tdStatus, ['ok', 'error']), eq(users.blocked, false)));
    for (const u of connected) {
      if (Date.now() - started > 40_000) break;
      const r = await syncUser(db, u.id, fetcher).catch(() => ({ ran: false, error: 'crashed' }));
      if (r.ran) out.synced++;
      if ('error' in r && r.error) out.errors++;
    }
    // With the foapps app, anyone may have a phone to notify (foapps.com knows); else only those with Pushover.
    const withPush = await db.select().from(users)
      .where(config.hubSecret ? eq(users.blocked, false) : and(sql`${users.poUser} IS NOT NULL`, eq(users.blocked, false)));
    for (const u of withPush) out.notified += await notifyUser(db, u, fetcher, clock.now()).catch(() => 0);
    return out;
  });

  /** After a change here, send it to Todoist within a couple of seconds. */
  app.addHook('onResponse', async (req, reply) => {
    const u = req.user;
    if (!u || req.method === 'GET' || reply.statusCode >= 400 || req.url.startsWith('/api/integrations') || req.url.startsWith('/api/cron')) return;
    if ((u.tdStatus === 'ok' || u.tdStatus === 'error') && u.tdDirection !== 'from') kickSync(db, u.id, fetcher);
  });
}
