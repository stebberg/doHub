import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp, type AppContext } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { config } from '../src/config.js';
import { clock } from '../src/lib/clock.js';
import mysql from 'mysql2/promise';
import { createHash, randomBytes } from 'node:crypto';
import { connectFoapps } from '../src/lib/foappsAuth.js';

/** The part of the foapps.com database that apps read (same columns as there). */
const FOAPPS_TABLES = [
  `CREATE TABLE users (id int AUTO_INCREMENT PRIMARY KEY, email varchar(190) NOT NULL UNIQUE, nickname varchar(30) NOT NULL UNIQUE,
    locale varchar(10) NOT NULL DEFAULT 'en', is_admin boolean NOT NULL DEFAULT false, email_verified_at datetime,
    blocked boolean NOT NULL DEFAULT false) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE sessions (id varchar(64) PRIMARY KEY, user_id int NOT NULL, expires_at datetime NOT NULL) DEFAULT CHARSET=utf8mb4`,
];

/** Who may use which app (foapps.com/admin): groups, their apps, their members. */
const ACCESS_TABLES = [
  `CREATE TABLE access_groups (id int AUTO_INCREMENT PRIMARY KEY, name varchar(60) NOT NULL, system_key varchar(40) UNIQUE) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE access_group_apps (group_id int NOT NULL, app varchar(20) NOT NULL, PRIMARY KEY (group_id, app)) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE access_group_members (group_id int NOT NULL, user_id int NOT NULL, PRIMARY KEY (group_id, user_id)) DEFAULT CHARSET=utf8mb4`,
];
const APP_KEYS = ['market', 'check', 'link', 'do', 'dm', 'stash', 'crew', 'range'];

/** foapps.com in tests: accounts and sessions are written straight into its database. */
export async function setupFoapps() {
  const pool = mysql.createPool({ uri: process.env.FOAPPS_DATABASE_URL!, connectionLimit: 2, timezone: 'Z' });
  for (const t of ['access_group_members', 'access_group_apps', 'access_groups']) await pool.query(`DROP TABLE IF EXISTS ${t}`);
  await pool.query('DROP TABLE IF EXISTS sessions');
  await pool.query('DROP TABLE IF EXISTS users');
  for (const t of FOAPPS_TABLES) await pool.query(t);
  for (const t of ACCESS_TABLES) await pool.query(t);
  // Everyone may use every app in tests, unless a test takes it away (denyApps).
  await pool.query("INSERT INTO access_groups (id, name, system_key) VALUES (1, 'Default user', 'default')");
  await pool.query(`INSERT INTO access_group_apps (group_id, app) VALUES ${APP_KEYS.map((k) => `(1, '${k}')`).join(', ')}`);
  const foapps = connectFoapps({ databaseUrl: process.env.FOAPPS_DATABASE_URL!, foappsUrl: 'http://foapps.invalid', touch: false });
  return {
    foapps, pool,
    /** Creates (or finds) an account and a session; returns the cookie value. */
    async login(email: string, nickname: string, opts: { verified?: boolean } = {}) {
      await pool.query('INSERT IGNORE INTO users (email, nickname, email_verified_at) VALUES (?, ?, ?)',
        [email.toLowerCase(), nickname, opts.verified === false ? null : new Date()]);
      const [[row]] = await pool.query<any[]>('SELECT id FROM users WHERE email = ?', [email.toLowerCase()]);
      const token = randomBytes(24).toString('base64url');
      await pool.query('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)',
        [createHash('sha256').update(token).digest('hex'), row.id, new Date(Date.now() + 86400_000)]);
      foapps.clearCache();
      return token;
    },
    /** Takes these apps from the default group (so only admins and members of other groups may use them). */
    async denyApps(apps: string[]) {
      await pool.query('DELETE FROM access_group_apps WHERE group_id = 1 AND app IN (?)', [apps]);
      foapps.clearCache();
    },
    /** Gives one account an app through a group of its own. */
    async grantApp(email: string, app: string) {
      const [[u]] = await pool.query<any[]>('SELECT id FROM users WHERE email = ?', [email.toLowerCase()]);
      const [res] = await pool.query<any>('INSERT INTO access_groups (name) VALUES (?)', [`g-${u.id}-${app}`]);
      await pool.query('INSERT INTO access_group_apps (group_id, app) VALUES (?, ?)', [res.insertId, app]);
      await pool.query('INSERT INTO access_group_members (group_id, user_id) VALUES (?, ?)', [res.insertId, u.id]);
      foapps.clearCache();
    },
    close: async () => { await foapps.close(); await pool.end(); },
  };
}
let foappsHolder: Awaited<ReturnType<typeof setupFoapps>> | null = null;
export const foappsTest = () => foappsHolder!;

export async function setup(extra: Partial<Pick<AppContext, 'fetch'>> = {}) {
  const { db, pool } = createDb(config.databaseUrl);
  // Fresh schema for every test file.
  const [rows] = await pool.query<any[]>('SHOW TABLES');
  await pool.query('SET FOREIGN_KEY_CHECKS=0');
  for (const r of rows) await pool.query(`DROP TABLE \`${Object.values(r)[0]}\``);
  await pool.query('SET FOREIGN_KEY_CHECKS=1');
  // Polar55 creates databases as latin1: start from that, so the first migration must fix it.
  await pool.query('ALTER DATABASE CHARACTER SET latin1 COLLATE latin1_swedish_ci');
  await runMigrations(db);
  clock.reset();
  const fo = foappsHolder = await setupFoapps();
  const app = await buildApp({ db, foapps: fo.foapps, ...extra });
  return { app, db, pool, fo, close: async () => { await app.close(); await pool.end(); await fo.close(); } };
}

/** A tiny "browser" that keeps cookies between requests. */
export function client(app: FastifyInstance) {
  const jar = new Map<string, string>();
  const store = (res: LightMyRequestResponse) => {
    for (const c of res.cookies) {
      if (c.value === '' || (c.expires && c.expires.getTime() < Date.now())) jar.delete(c.name);
      else jar.set(c.name, c.value);
    }
  };
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const res = await app.inject({
      method, url, payload: payload as any,
      cookies: Object.fromEntries(jar),
    });
    store(res);
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  /** multipart/form-data upload: plain fields, then files. */
  const upload = async (url: string, fields: Record<string, string>, parts: { name: string; filename: string; type: string; data: Buffer }[]) => {
    const boundary = '----dohubtest' + Math.random().toString(16).slice(2);
    const chunks: Buffer[] = [];
    for (const [k, v] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    for (const p of parts) {
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.type}\r\n\r\n`));
      chunks.push(p.data, Buffer.from('\r\n'));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    const res = await app.inject({
      method: 'POST', url, payload: Buffer.concat(chunks), cookies: Object.fromEntries(jar),
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const raw = (url: string) => app.inject({ method: 'GET', url, cookies: Object.fromEntries(jar) });
  return {
    jar, upload, raw,
    get: (u: string) => call('GET', u),
    post: (u: string, p: unknown = {}) => call('POST', u, p),
    patch: (u: string, p: unknown) => call('PATCH', u, p),
    put: (u: string, p: unknown = {}) => call('PUT', u, p),
    del: (u: string) => call('DELETE', u),
  };
}

/** A logged-in client: a foapps account with a session (the app creates its user on the first request). */
export async function loggedIn(app: FastifyInstance, email: string, nickname: string) {
  const c = client(app);
  c.jar.set('fo_session', await foappsTest().login(email, nickname));
  const me = await c.get('/api/me');
  if (!me.body?.me) throw new Error(`login failed: ${JSON.stringify(me.body)}`);
  return c;
}
