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
}

export interface Foapps {
  /** The account behind a session cookie value, or null (no/ended session, blocked account). */
  accountForToken(token: string | undefined): Promise<Account | null>;
  /** Looks an account up by its public name (e.g. to share with someone who never opened this app). */
  accountByNickname(nickname: string): Promise<Account | null>;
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

  const toAccount = (r: Record<string, unknown>): Account => ({
    id: Number(r.id), email: String(r.email), nickname: String(r.nickname), locale: String(r.locale), isAdmin: !!r.is_admin,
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
    clearCache: () => cache.clear(),
    close: () => pool.end(),
  };
}
