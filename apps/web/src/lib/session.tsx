import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Me } from '@dohub/shared';
import { onUnauthorized, publicConfig } from './api';
import { setLocale } from '../i18n';

/** Why we couldn't find out who is logged in (not the same as "not logged in"). */
export interface SessionError { status: number; type: string }

interface Session {
  me: Me | null;
  loading: boolean;
  error: SessionError | null;
  setMe: (me: Me | null) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}
const Ctx = createContext<Session>(null as unknown as Session);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<SessionError | null>(null);

  const setMe = useCallback((m: Me | null) => {
    setMeState(m);
    if (m) setLocale(m.locale);
  }, []);
  const refresh = useCallback(async () => {
    let res: Response | null = null;
    try {
      res = await fetch('/api/me', { credentials: 'same-origin' });
    } catch {
      // Offline: keep the cached user so the cached bookmarks stay usable.
    }
    if (res) {
      const type = res.headers.get('content-type') ?? '';
      const data = type.includes('json') ? await res.json().catch(() => undefined) : undefined;
      if (res.status === 401 || (res.ok && data && data.me === null)) {
        setError(null);
        setMe(null); // really logged out: off to foapps.com
      } else if (res.ok && data?.me) {
        setError(null);
        setMe(data.me);
        try { sessionStorage.removeItem(BOUNCES); } catch { /* ignore */ }
      } else {
        // Something between the browser and the server (a proxy, a filter) answered instead. Logging in
        // again wouldn't help and would only bounce between here and foapps.com, so say so instead.
        setError({ status: res.status, type: type.split(';')[0] || '-' });
      }
    }
    setLoading(false);
  }, [setMe]);
  const logout = useCallback(async () => {
    // Logs out of foapps.com, which is every foapps app; then back to this app's start.
    window.location.assign(`${(await publicConfig()).foappsUrl}/logout?return=${encodeURIComponent(window.location.origin + '/')}`);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  // A 401 while using the app: find out again who is logged in (none → off to foapps.com to log in).
  useEffect(() => onUnauthorized(() => void refresh()), [refresh]);
  return <Ctx.Provider value={{ me, loading, error, setMe, refresh, logout }}>{children}</Ctx.Provider>;
}
export const useSession = () => useContext(Ctx);

/**
 * Sends the browser to foapps.com to log in, and back to this page afterwards.
 * Returns false (and goes nowhere) if we were just sent back from there several times: that's a loop.
 */
const BOUNCES = 'dohub.loginBounces';
export function loginLooping(): boolean {
  try {
    const recent = (JSON.parse(sessionStorage.getItem(BOUNCES) ?? '[]') as number[]).filter((t) => Date.now() - t < 60_000);
    return recent.length >= 3;
  } catch { return false; }
}
export async function foappsLogin() {
  try {
    const recent = (JSON.parse(sessionStorage.getItem(BOUNCES) ?? '[]') as number[]).filter((t) => Date.now() - t < 60_000);
    sessionStorage.setItem(BOUNCES, JSON.stringify([...recent, Date.now()]));
  } catch { /* no storage: no loop guard */ }
  window.location.assign(`${(await publicConfig()).foappsUrl}/login?return=${encodeURIComponent(window.location.href)}`);
}
