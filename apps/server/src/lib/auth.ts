import type { FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { FOAPPS_COOKIE, NO_ACCESS, canUse, type Account, type Foapps } from './foappsAuth.js';
import { ApiError, unauthorized } from './errors.js';

export type User = typeof users.$inferSelect;

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
    /** Logged in on foapps.com, but may not use this app (foapps.com/admin gives the right). */
    noAccess: boolean;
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

export async function loadUser(db: Db, foapps: Foapps, request: FastifyRequest): Promise<User | null> {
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
