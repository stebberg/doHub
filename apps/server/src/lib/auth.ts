import type { FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { Db } from '../db/client.js';
import { devices, users } from '../db/schema.js';
import { FOAPPS_COOKIE, NO_ACCESS, canUse, type Account, type Foapps } from './foappsAuth.js';
import { ApiError, unauthorized } from './errors.js';

export type User = typeof users.$inferSelect;

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
    /** Logged in on foapps.com, but may not use this app (foapps.com/admin gives the right). */
    noAccess: boolean;
    /** Set when the request came from the Windows app with its device token. */
    deviceId: string | null;
  }
}

/** This app's key in the rights set on foapps.com. */
export const APP_KEY = 'do';

export const noAccess = () => new ApiError(403, NO_ACCESS);

/** This app's user for a foapps account, created on the first visit. Email, nickname and language follow the account. */
export async function userForAccount(db: Db, account: Account): Promise<User> {
  let [user] = await db.select().from(users).where(eq(users.accountId, account.id));
  if (!user) {
    await db.insert(users).values({ accountId: account.id, email: account.email, nickname: account.nickname, locale: account.locale })
      .onDuplicateKeyUpdate({ set: { accountId: account.id } });
    [user] = await db.select().from(users).where(eq(users.accountId, account.id));
  } else if (user.email !== account.email || user.nickname !== account.nickname || user.locale !== account.locale) {
    await db.update(users).set({ email: account.email, nickname: account.nickname, locale: account.locale }).where(eq(users.id, user.id));
    [user] = await db.select().from(users).where(eq(users.id, user.id));
  }
  return user!;
}

/** Device tokens of the Windows app start with this. */
export const DEVICE_TOKEN_PREFIX = 'dod_';
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const SEEN_EVERY_MS = 10 * 60_000;

/** The user behind the Windows app's `Authorization: Bearer dod_…`, with the same account checks as the cookie. */
async function deviceUser(db: Db, foapps: Foapps, request: FastifyRequest, token: string): Promise<User | null> {
  if (token.length > 200) return null;
  const [device] = await db.select().from(devices).where(eq(devices.tokenHash, tokenHash(token)));
  if (!device) return null;
  const [user] = await db.select().from(users).where(eq(users.id, device.userId));
  if (!user) return null;
  const account = await foapps.accountById(user.accountId);
  if (!account) return null;
  if (!canUse(account, APP_KEY)) { request.noAccess = true; return null; }
  request.deviceId = device.id;
  const version = String(request.headers['x-dohub-app'] ?? '').slice(0, 40) || device.appVersion;
  if (!device.lastSeenAt || Date.now() - device.lastSeenAt.getTime() > SEEN_EVERY_MS || version !== device.appVersion) {
    await db.update(devices).set({ lastSeenAt: new Date(), appVersion: version }).where(eq(devices.id, device.id));
  }
  return user.blocked ? null : userForAccount(db, account);
}

export async function loadUser(db: Db, foapps: Foapps, request: FastifyRequest): Promise<User | null> {
  const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
  if (bearer?.startsWith(DEVICE_TOKEN_PREFIX)) return deviceUser(db, foapps, request, bearer);
  const account = await foapps.accountForToken(request.cookies[FOAPPS_COOKIE]);
  if (!account) return null;
  if (!canUse(account, APP_KEY)) { request.noAccess = true; return null; }
  const user = await userForAccount(db, account);
  return user.blocked ? null : user;
}

export function requireUser(request: FastifyRequest): User {
  if (request.noAccess) throw noAccess();
  if (!request.user) throw unauthorized();
  return request.user;
}
