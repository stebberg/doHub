/**
 * Notifications in the foapps iPhone app: the app's phones are known to foapps.com, which sends them on. A hub asks
 * it (server to server, with the shared HUB_SECRET) to notify an account; foapps.com does nothing when the person has
 * no phone with the app. The same file is used in every foapps hub that sends notifications.
 */
export interface AppNotification {
  title: string;
  body?: string;
  /** Where in this hub's web app a tap goes. */
  path?: string;
  /** A later notification with the same id replaces this one. */
  collapseId?: string;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** True when foapps.com sent it to at least one phone. Never throws. */
export async function notifyApp(opts: { foappsUrl: string; hubSecret: string; hub: string; fetcher?: Fetch },
  accountId: number, n: AppNotification): Promise<boolean> {
  if (!opts.hubSecret) return false;
  try {
    const res = await (opts.fetcher ?? fetch)(`${opts.foappsUrl.replace(/\/$/, '')}/api/hub/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.hubSecret}` },
      body: JSON.stringify({ accountId, hub: opts.hub, title: n.title.slice(0, 200), body: (n.body ?? '').slice(0, 1000), path: n.path ?? '/', collapseId: n.collapseId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    return ((await res.json()) as { sent?: number }).sent! > 0;
  } catch {
    return false;
  }
}
