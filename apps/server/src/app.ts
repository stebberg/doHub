import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import { ZodError } from 'zod';
import type { PublicConfig } from '@dohub/shared';
import type { Db } from './db/client.js';
import { config } from './config.js';
import { ApiError } from './lib/errors.js';
import { loadUser } from './lib/auth.js';
import { connectFoapps, type Foapps } from './lib/foappsAuth.js';
import { healthRoutes } from './routes/health.js';
import { meRoutes } from './routes/me.js';
import { categoryRoutes } from './routes/categories.js';
import { itemRoutes } from './routes/items.js';
import { fileRoutes } from './routes/files.js';
import { integrationRoutes } from './routes/integrations.js';
import { deviceRoutes } from './routes/devices.js';
import type { Fetch } from './lib/todoist.js';
import { cancelKicks } from './lib/sync.js';

/** `fetch` replaces the network for Todoist and Pushover (tests). */
export interface AppContext { db: Db; foapps?: Foapps; fetch?: Fetch }

export async function buildApp(ctx: AppContext, opts: { webDist?: string; logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: (_addr: string, hop: number) => hop < config.trustProxyHops, bodyLimit: 2 * 1024 * 1024 });

  await app.register(cookie, { secret: config.cookieSecret });
  await app.register(rateLimit, { global: false });
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes } });

  // Who is logged in comes from the one foapps account (see lib/foappsAuth.ts).
  const foapps = ctx.foapps ?? connectFoapps({ databaseUrl: config.foappsDatabaseUrl, foappsUrl: config.foappsUrl });
  if (!ctx.foapps) app.addHook('onClose', async () => { await foapps.close(); });
  ctx = { ...ctx, foapps };
  app.addHook('onClose', async () => { cancelKicks(); });

  app.decorateRequest('user', null);

  app.decorateRequest('noAccess', false);
  app.decorateRequest('deviceId', null);
  app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/')) return;
    // Changes must come from our own pages (cookies are SameSite=Lax, this closes the rest).
    const origin = request.headers.origin;
    if (request.method !== 'GET' && request.method !== 'HEAD' && origin && origin !== config.appUrl) {
      throw new ApiError(403, 'forbidden');
    }
    request.user = await loadUser(ctx.db, foapps, request);
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).send({ error: err.code });
    if (err instanceof ZodError) return reply.status(400).send({ error: 'invalid_input', issues: err.issues });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) return reply.status(413).send({ error: 'too_large' });
    if (status === 429) return reply.status(429).send({ error: 'rate_limited' });
    if (status && status < 500) return reply.status(status).send({ error: 'invalid_input' });
    request.log.error(err);
    return reply.status(500).send({ error: 'generic' });
  });

  await app.register(async (api) => {
    await healthRoutes(api, ctx);
    /** Public settings the web app needs before anyone is logged in. */
    api.get('/config', async (): Promise<PublicConfig> => ({ foappsUrl: config.foappsUrl, maxUploadBytes: config.maxUploadBytes }));
    await meRoutes(api, ctx);
    await categoryRoutes(api, ctx);
    await itemRoutes(api, ctx);
    await fileRoutes(api, ctx);
    await integrationRoutes(api, ctx);
    await deviceRoutes(api, ctx);
  }, { prefix: '/api' });

  // In production the same Node app serves the built web app (single domain, no CORS).
  if (opts.webDist && fs.existsSync(opts.webDist)) {
    await app.register(fastifyStatic, {
      root: opts.webDist, wildcard: false, maxAge: '1h',
      // Hashed build files never change: cache them for good.
      setHeaders: (res, filePath) => {
        if (filePath.includes('/assets/')) res.header('cache-control', 'public, max-age=31536000, immutable');
        else if (filePath.endsWith('index.html')) res.header('cache-control', 'no-cache');
      },
    });
    app.setNotFoundHandler((request, reply) => {
      // Missing build files (e.g. an old tab after a deploy) must not get index.html back.
      if (request.url.startsWith('/api/') || request.url.startsWith('/assets/') || request.method !== 'GET') {
        return reply.status(404).send({ error: 'not_found' });
      }
      return reply.type('text/html').header('cache-control', 'no-cache').sendFile('index.html');
    });
  }
  return app;
}
