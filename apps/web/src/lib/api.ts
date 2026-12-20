export class ApiError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

/** Called when the server says we are not logged in (the foapps session ended or was signed out elsewhere). */
let unauthorized: () => void = () => undefined;
export const onUnauthorized = (fn: () => void) => { unauthorized = fn; };

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${url}`, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401) unauthorized();
  // Logged in, but this account may not use the app: foapps.com explains (and an admin can give the right).
  if (res.status === 403 && data?.error === 'no_access') void publicConfig().then((c) => window.location.replace(`${c.foappsUrl}/no-access?app=do`));
  if (!res.ok) throw Object.assign(new ApiError(res.status, data?.error ?? 'generic'), data && typeof data === 'object' ? { ...data, code: data.error ?? 'generic' } : {});
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body: unknown = {}) => request<T>('POST', url, body),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  put: <T>(url: string, body: unknown = {}) => request<T>('PUT', url, body),
  del: <T>(url: string) => request<T>('DELETE', url),
};

/** Translation key for an error thrown by `api`. */
export const errorKey = (e: unknown) => `errors.${e instanceof ApiError ? e.code : 'generic'}`;

/** Public settings (cached for the page's lifetime). */
let configPromise: Promise<import('@dohub/shared').PublicConfig> | null = null;
export const publicConfig = () => (configPromise ??= api.get<import('@dohub/shared').PublicConfig>('/config').catch(() => ({ foappsUrl: 'https://foapps.com', maxUploadBytes: 50 * 1024 * 1024 })));
