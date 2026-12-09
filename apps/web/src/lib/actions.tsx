import { api, ApiError } from './api';
import { changed, run, toast } from './data';
import { confirmDialog, openDialog, Modal } from '../components/Dialogs';
import i18n from '../i18n';

const t = (k: string, o: Record<string, unknown> = {}) => i18n.t(k, o) as string;

/** Marks an item done; with open subitems, asks first whether to complete them too. */
export async function completeItem(id: number): Promise<boolean> {
  try {
    await api.post(`/items/${id}/complete`, {});
    changed();
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'open_subitems') {
      const count = (e as ApiError & { count?: number }).count;
      const ok = await askYes(t('complete.title'), t('complete.ask', { count: count ?? 0 }), t('complete.all'));
      if (!ok) return false;
      return (await run(() => api.post(`/items/${id}/complete`, { all: true }))) !== undefined;
    }
    toast(t(`errors.${e instanceof ApiError ? e.code : 'generic'}`), true);
    return false;
  }
}
export const reopenItem = (id: number) => run(() => api.post(`/items/${id}/reopen`));
export const toggleDone = (id: number, done: boolean) => (done ? reopenItem(id) : completeItem(id));

export async function deleteItem(id: number, title: string, subTotal: number) {
  if (!(await confirmDialog(subTotal ? t('item.delete_with_subs', { title, count: subTotal }) : t('item.delete_q', { title })))) return false;
  return (await run(() => api.del(`/items/${id}`))) !== undefined;
}

export const moveItem = (id: number, to: { categoryId: number | null } | { parentId: number } | { toTop: true }, beforeId?: number | null) =>
  run(() => api.post(`/items/${id}/move`, { ...to, beforeId: beforeId ?? null }));

export function askYes(title: string, text: string, yes: string): Promise<boolean> {
  return openDialog<boolean>((done) => (
    <Modal title={title} onClose={() => done(false)}>
      <p>{text}</p>
      <div className="row end">
        <button className="btn secondary" onClick={() => done(false)}>{t('app.cancel')}</button>
        <button className="btn" autoFocus onClick={() => done(true)}>{yes}</button>
      </div>
    </Modal>
  )).then((v) => !!v);
}
