import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Category } from '@dohub/shared';
import { api, errorKey } from './api';
import i18n from '../i18n';

/**
 * A change counter: anything that changes data calls `changed()`, and every view that loaded data
 * loads it again. Simple, and with one person's to-do list fast enough.
 */
let version = 0;
const listeners = new Set<() => void>();
export function changed() { version++; for (const l of listeners) l(); }
export const useVersion = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => version);

/** Loads with `load` now and after every change. Keeps the previous data while reloading. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: unknown; reload: () => void } {
  const v = useVersion();
  const [state, setState] = useState<{ data: T | null; error: unknown }>({ data: null, error: null });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  // A new target (another category, another item): drop what was shown so it doesn't flash.
  const key = JSON.stringify(deps);
  const lastKey = useRef(key);
  useEffect(() => {
    let alive = true;
    if (lastKey.current !== key) { lastKey.current = key; setState({ data: null, error: null }); }
    loadRef.current().then((data) => { if (alive) setState({ data, error: null }); }, (error) => { if (alive) setState((s) => ({ data: s.data, error })); });
    return () => { alive = false; };
  }, [key, v, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

export interface CategoryData { categories: Category[]; inboxCount: number }
export const useCategories = () => useLoad(() => api.get<CategoryData>('/categories'), []);

/** Runs a change, then tells every view; errors become a toast. */
export async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    const r = await fn();
    changed();
    return r;
  } catch (e) {
    toast(i18n.t(errorKey(e)), true);
    changed();
    return undefined;
  }
}

// ---- Toast ----
let toastState: { text: string; error: boolean; id: number } | null = null;
const toastListeners = new Set<() => void>();
export function toast(text: string, error = false) {
  const id = Date.now();
  toastState = { text, error, id };
  for (const l of toastListeners) l();
  setTimeout(() => { if (toastState?.id === id) { toastState = null; for (const l of toastListeners) l(); } }, error ? 5000 : 2500);
}
export const useToast = () => useSyncExternalStore((cb) => { toastListeners.add(cb); return () => toastListeners.delete(cb); }, () => toastState);
export function dismissToast() { toastState = null; for (const l of toastListeners) l(); }

// ---- Dates (the person's own calendar day, not UTC) ----
export const todayIso = () => isoDay(new Date());
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function addDays(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return isoDay(new Date(y, m - 1, d + n));
}
/** "Today", "Tomorrow", "Yesterday", weekday within a week, else "12 Dec" (with year if not this year). */
export function dueLabel(iso: string): string {
  const today = todayIso();
  if (iso === today) return i18n.t('due.today');
  if (iso === addDays(today, 1)) return i18n.t('due.tomorrow');
  if (iso === addDays(today, -1)) return i18n.t('due.yesterday');
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  if (iso > today && iso <= addDays(today, 6)) return date.toLocaleDateString('en-GB', { weekday: 'long' });
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(y !== new Date().getFullYear() && { year: 'numeric' }) });
}
export function dueClass(iso: string | null, time?: string | null) {
  if (!iso) return '';
  const today = todayIso();
  if (iso < today) return 'overdue';
  if (iso > today) return 'later';
  if (time) { const now = new Date(); const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`; if (time < hm) return 'overdue'; }
  return 'today';
}

export const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
