import type { Fetch } from './todoist.js';

/** Pushover (pushover.net): notifications on the phone. Each person brings their own app token and user key. */
const API = 'https://api.pushover.net/1';

export interface PushoverMessage { title: string; message: string; url?: string; urlTitle?: string }

async function call(fetcher: Fetch, path: string, form: Record<string, string>) {
  const res = await fetcher(`${API}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res) return { ok: false, error: "Couldn't reach Pushover." };
  const data = await res.json().catch(() => null) as { status?: number; errors?: string[] } | null;
  if (res.ok && data?.status === 1) return { ok: true as const };
  return { ok: false as const, error: data?.errors?.join(' ') || `Pushover answered ${res.status}.` };
}

export const validatePushover = (fetcher: Fetch, token: string, user: string) => call(fetcher, 'users/validate.json', { token, user });

export function sendPushover(fetcher: Fetch, token: string, user: string, m: PushoverMessage) {
  return call(fetcher, 'messages.json', {
    token, user, title: m.title.slice(0, 250), message: m.message.slice(0, 1024) || '–',
    ...(m.url && { url: m.url, url_title: (m.urlTitle ?? 'Open in doHub').slice(0, 100) }),
  });
}
