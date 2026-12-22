import { createHash } from 'node:crypto';
import mysql from 'mysql2/promise';

/**
 * Who is logged in, from the one foapps account (foapps.com).
 *
 * foapps.com sets the cookie `fo_session` for the whole domain, so this app gets it too. The session and the
 * account are read from the foapps database with a read-only connection; while the session is used here,
 * foapps.com is told now and then so it doesn't run out. The same file is used in every foapps app.
 */
export const FOAPPS_COOKIE = 'fo_session';

export interface Account {
  id: number;
  email: string;
  nickname: string;
  locale: string;
  isAdmin: boolean;
  /** The apps (subdomain keys: link, market …) the account's groups may use; see canUse (admins may use all). */
  apps: string[];
}

export interface Foapps {
  /** The account behind a session cookie value, or null (no/ended session, blocked account). */
  accountForToken(token: string | undefined): Promise<Account | null>;
  /** Looks an account up by its public name (e.g. to share with someone who never opened this app). */
  accountByNickname(nickname: string): Promise<Account | null>;
  /** An account by id with its apps, or null when blocked or gone (for the Windows app's device tokens). */
  accountById(id: number): Promise<Account | null>;
  /** The apps an account's groups may use (for requests made with an app's own API token instead of the cookie). */
  appsFor(accountId: number): Promise<string[]>;
  /** Forget cached answers (tests). */
  clearCache(): void;
  close(): Promise<void>;
}

/** Short, so logging out on foapps.com reaches every app within seconds. */
const CACHE_MS = 5_000;
const TOUCH_MS = 3600_000;

export function connectFoapps(opts: { databaseUrl: string; foappsUrl: string; touch?: boolean }): Foapps {
  const pool = mysql.createPool({ uri: opts.databaseUrl, connectionLimit: 3, timezone: 'Z' });
  pool.pool.on('connection', (conn) => { conn.query("SET time_zone = '+00:00'"); });
  const cache = new Map<string, { account: Account | null; at: number }>();
  const touched = new Map<string, number>();

  /** The apps of the default group (every account) and of the account's own groups (set on foapps.com/admin). */
  const appsOf = async (userId: number): Promise<string[]> => {
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT ga.app FROM access_group_apps ga
         JOIN access_groups g ON g.id = ga.group_id
         LEFT JOIN access_group_members m ON m.group_id = g.id AND m.user_id = ?
        WHERE g.system_key = 'default' OR m.user_id IS NOT NULL`, [userId]);
    return rows.map((r) => String(r.app));
  };

  const toAccount = (r: Record<string, unknown>): Account => ({
    id: Number(r.id), email: String(r.email), nickname: String(r.nickname), locale: String(r.locale), isAdmin: !!r.is_admin, apps: [],
  });

  /** Tell foapps.com the session is in use (at most once an hour per session; failures don't matter). */
  const touch = (token: string, id: string) => {
    if (opts.touch === false) return;
    const last = touched.get(id) ?? 0;
    if (Date.now() - last < TOUCH_MS) return;
    touched.set(id, Date.now());
    if (touched.size > 10_000) touched.clear();
    void fetch(`${opts.foappsUrl}/api/session/touch`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
  };

  return {
    async accountForToken(token) {
      if (!token || token.length > 200) return null;
      const id = createHash('sha256').update(token).digest('hex');
      const hit = cache.get(id);
      if (hit && Date.now() - hit.at < CACHE_MS) {
        if (hit.account) touch(token, id);
        return hit.account;
      }
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT u.id, u.email, u.nickname, u.locale, u.is_admin
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.id = ? AND s.expires_at > UTC_TIMESTAMP() AND u.blocked = 0 AND u.email_verified_at IS NOT NULL
          LIMIT 1`, [id]);
      const account = rows[0] ? toAccount(rows[0]) : null;
      if (account && !account.isAdmin) account.apps = await appsOf(account.id);
      if (cache.size > 5000) cache.clear();
      cache.set(id, { account, at: Date.now() });
      if (account) touch(token, id);
      return account;
    },
    async accountByNickname(nickname) {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT id, email, nickname, locale, is_admin FROM users WHERE nickname = ? AND blocked = 0 AND email_verified_at IS NOT NULL LIMIT 1',
        [nickname]);
      return rows[0] ? toAccount(rows[0]) : null;
    },
    async accountById(accountId) {
      const key = `id:${accountId}`;
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.account;
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT id, email, nickname, locale, is_admin FROM users WHERE id = ? AND blocked = 0 AND email_verified_at IS NOT NULL LIMIT 1',
        [accountId]);
      const account = rows[0] ? toAccount(rows[0]) : null;
      if (account && !account.isAdmin) account.apps = await appsOf(account.id);
      if (cache.size > 5000) cache.clear();
      cache.set(key, { account, at: Date.now() });
      return account;
    },
    appsFor: (accountId) => appsOf(accountId),
    clearCache: () => cache.clear(),
    close: () => pool.end(),
  };
}

/** May this account use the app (its subdomain key)? Admins may use every app; others get rights through groups. */
export const canUse = (account: Account, app: string) => account.isAdmin || account.apps.includes(app);

/** The error code an app answers with (403) when the account may not use it; its web page then shows foapps.com/no-access. */
export const NO_ACCESS = 'no_access';
