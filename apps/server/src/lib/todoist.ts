import { randomUUID } from 'node:crypto';

/** Todoist's Sync API (v1): reads changes since a sync token, and takes batches of commands. */
export const SYNC_URL = 'https://api.todoist.com/api/v1/sync';

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export class TodoistError extends Error {
  constructor(public kind: 'token' | 'rate' | 'unreachable' | 'failed', message: string = kind) { super(message); }
}

export interface TDue { date: string; timezone?: string | null; string?: string; lang?: string; is_recurring?: boolean }
export interface TProject {
  id: string; name: string; parent_id?: string | null; child_order?: number; inbox_project?: boolean;
  is_deleted?: boolean; is_archived?: boolean;
}
export interface TSection { id: string; name: string; project_id: string; section_order?: number; is_deleted?: boolean; is_archived?: boolean }
export interface TItem {
  id: string; content: string; description?: string; project_id: string; section_id?: string | null; parent_id?: string | null;
  child_order?: number; checked?: boolean; is_deleted?: boolean; due?: TDue | null; completed_at?: string | null; updated_at?: string | null;
}
export interface TNote {
  id: string; item_id: string; content: string; posted_at?: string; is_deleted?: boolean;
  file_attachment?: { file_name?: string; file_type?: string; file_url?: string; file_size?: number } | null;
}
export interface TUser { inbox_project_id?: string; tz_info?: { timezone?: string } }
export interface TCommand { type: string; uuid: string; temp_id?: string; args: Record<string, unknown> }
export interface TCommandError { error?: string; error_code?: number; http_code?: number }
export interface TSyncResponse {
  full_sync?: boolean; sync_token?: string; user?: TUser;
  projects?: TProject[]; sections?: TSection[]; items?: TItem[]; notes?: TNote[];
  sync_status?: Record<string, 'ok' | TCommandError>; temp_id_mapping?: Record<string, string>;
}

export async function todoistSync(fetcher: Fetch, token: string, body: Record<string, string>): Promise<TSyncResponse> {
  const res = await fetcher(SYNC_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res) throw new TodoistError('unreachable', "Couldn't reach Todoist.");
  if (res.status === 401 || res.status === 403) throw new TodoistError('token', 'Todoist refused the token.');
  if (res.status === 429) throw new TodoistError('rate', 'Todoist says too many requests; trying again later.');
  if (!res.ok) throw new TodoistError('failed', `Todoist answered ${res.status}.`);
  return await res.json() as TSyncResponse;
}

export const newUuid = () => randomUUID();
