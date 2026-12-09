import { useEffect } from 'react';
import { api } from './api';
import { changed } from './data';
import { useSession } from './session';

/**
 * While doHub is open: ask the server to sync with Todoist on load, when the tab gets focus and every minute,
 * and reload the lists when something came in. Stops asking when Todoist isn't connected.
 * Also tells the server the browser's time zone (reminders at the right local time).
 */
export function useBackgroundSync() {
  const { me } = useSession();
  useEffect(() => {
    if (!me) return;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz !== me.timezone) void api.patch('/me', { timezone: tz }).catch(() => undefined);
  }, [me]);

  useEffect(() => {
    if (!me) return;
    let off = false;
    let last = 0;
    const tick = async () => {
      if (off || document.visibilityState !== 'visible' || Date.now() - last < 15_000) return;
      last = Date.now();
      try {
        const r = await api.post<{ applied: number; status: string }>('/integrations/todoist/sync');
        if (r.status === 'off') off = true;
        if (r.applied > 0) changed();
      } catch { /* try again later */ }
    };
    void tick();
    const timer = setInterval(() => void tick(), 60_000);
    const onFocus = () => void tick();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    // Connecting in Settings turns it on again.
    const onSettings = () => { off = false; last = 0; };
    window.addEventListener('dohub:integrations', onSettings);
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); window.removeEventListener('dohub:integrations', onSettings); };
  }, [me?.id]);
}
