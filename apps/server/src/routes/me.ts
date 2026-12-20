import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { updateMeSchema, type Me } from '@dohub/shared';
import type { AppContext } from '../app.js';
import { users } from '../db/schema.js';
import { requireUser, type User, noAccess } from '../lib/auth.js';
import { isTimeZone } from '../lib/time.js';

export function toMe(user: User): Me {
  let expandedCategories: number[] = [];
  try { expandedCategories = user.expandedCategories ? JSON.parse(user.expandedCategories) : []; } catch { /* ignore */ }
  return { id: user.id, email: user.email, nickname: user.nickname, locale: user.locale, expandedCategories, timezone: user.timezone };
}

/** doHub settings. Name, email and login belong to the foapps account (foapps.com/account). */
export async function meRoutes(app: FastifyInstance, { db }: AppContext) {
  app.get('/me', async (req) => {
    if (req.noAccess) throw noAccess();
    return { me: req.user ? toMe(req.user) : null };
  });

  app.patch('/me', async (req) => {
    const user = requireUser(req);
    const { expandedCategories, timezone } = updateMeSchema.parse(req.body);
    if (timezone && isTimeZone(timezone)) await db.update(users).set({ timezone }).where(eq(users.id, user.id));
    if (expandedCategories) {
      await db.update(users).set({ expandedCategories: JSON.stringify([...new Set(expandedCategories)]) }).where(eq(users.id, user.id));
    }
    const [fresh] = await db.select().from(users).where(eq(users.id, user.id));
    return { me: toMe(fresh!) };
  });
}
