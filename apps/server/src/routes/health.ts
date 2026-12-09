import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { AppContext } from '../app.js';
import { config } from '../config.js';

export async function healthRoutes(app: FastifyInstance, { db }: AppContext) {
  app.get('/health', async (_req, reply) => {
    let dbStatus = 'ok';
    try {
      await db.execute(sql`select 1`);
    } catch {
      dbStatus = 'error';
    }
    reply.header('cache-control', 'no-store');
    return { ok: dbStatus === 'ok', db: dbStatus, version: config.version };
  });
}
