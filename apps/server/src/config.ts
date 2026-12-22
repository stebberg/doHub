import path from 'node:path';

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing environment variable ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === 'production';
const appUrl = new URL(env('APP_URL', isProd ? undefined : 'http://localhost:5173'));

export const config = {
  isProd,
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: env('DATABASE_URL', isProd ? undefined : 'mysql://dohub:dohub@localhost:3306/dohub'),
  /** The one foapps account: login happens on foapps.com, its database says who is logged in (read-only). */
  foappsDatabaseUrl: env('FOAPPS_DATABASE_URL', isProd ? undefined : 'mysql://foapps:foapps@localhost:3306/foapps'),
  foappsUrl: env('FOAPPS_URL', isProd ? 'https://foapps.com' : 'http://localhost:4000').replace(/\/$/, ''),
  appUrl: appUrl.origin,
  /** Reverse proxies in front of the app (cPanel's Apache = 1); used for client IPs in rate limits. */
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 1),
  cookieSecret: env('COOKIE_SECRET', isProd ? undefined : 'dev-only-cookie-secret-change-me-0123456789'),
  cronSecret: process.env.CRON_SECRET ?? '',
  /** Shared with foapps.com: asks it to send notifications to the foapps iPhone app. */
  hubSecret: process.env.HUB_SECRET ?? '',
  version: process.env.GIT_SHA ?? (globalThis as { __GIT_SHA__?: string }).__GIT_SHA__ ?? 'dev',
  /** Uploaded files live outside the app folder so deploys never touch them: ~/foapps/dohub-data/files. */
  dataDir: process.env.DATA_DIR ?? defaultDataDir(),
  /** Largest file a person can attach to an item or a comment. */
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 50) * 1024 * 1024,
  sessionDays: 90,
};

function defaultDataDir(): string {
  // Bundled build: ~/foapps/doHub/apps/server/dist -> ~/foapps/dohub-data. In dev: ./data in the repo.
  if (typeof __dirname !== 'undefined' && __dirname.endsWith('dist')) return path.resolve(__dirname, '../../../../dohub-data');
  return path.resolve(process.cwd(), isProd ? '../dohub-data' : 'data');
}
