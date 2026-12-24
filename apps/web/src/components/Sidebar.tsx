import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useNavigate } from 'react-router';
import type { Category } from '@dohub/shared';
import { api, publicConfig } from '../lib/api';
import { run, todayIso, useCategories } from '../lib/data';
import { dragProps, dropProps, dragging, zoneOf, type Zone } from '../lib/dnd';
import { moveItem } from '../lib/actions';
import { menuHandlers, openMenu, type MenuItem } from './ContextMenu';
import { confirmDialog, pickIcon, prompt } from './Dialogs';
import { openCategorySettings } from './CategorySettings';
import { useSession } from '../lib/session';
import { Icon } from './Icon';

/** Which categories are open, remembered on the server (all devices). */
function useExpanded() {
  const { me, setMe } = useSession();
  const [open, setOpen] = useState<Set<number>>(() => new Set(me?.expandedCategories ?? []));
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = (next: Set<number>) => {
    setOpen(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void api.patch<{ me: typeof me }>('/me', { expandedCategories: [...next] }).then((r) => r.me && setMe(r.me)).catch(() => undefined);
    }, 600);
  };
  return {
    isOpen: (id: number) => open.has(id),
    toggle: (id: number) => { const n = new Set(open); if (n.has(id)) n.delete(id); else n.add(id); save(n); },
    expand: (id: number) => { if (!open.has(id)) { const n = new Set(open); n.add(id); save(n); } },
  };
}

export async function addCategory(parentId: number | null) {
  const name = await prompt(parentId ? 'New subcategory' : 'New category', 'Name');
  if (!name) return null;
  const r = await run(() => api.post<{ id: number }>('/categories', { name, parentId }));
  return r?.id ?? null;
}

export async function deleteCategory(c: Category, after?: () => void) {
  const usage = await api.get<{ categories: number; items: number }>(`/categories/${c.id}/usage`);
  const parts = [usage.categories && `${usage.categories} subcategor${usage.categories === 1 ? 'y' : 'ies'}`, usage.items && `${usage.items} item${usage.items === 1 ? '' : 's'}`].filter(Boolean);
  const text = parts.length ? `Delete “${c.name}” with ${parts.join(' and ')}? This can't be undone.` : `Delete “${c.name}”?`;
  if (!(await confirmDialog(text))) return;
  if (await run(() => api.del(`/categories/${c.id}`))) after?.();
}

export function categoryMenu(c: Category, nav: (to: string) => void, expand: (id: number) => void): MenuItem[] {
  return [
    { label: 'Add subcategory', onClick: async () => { const id = await addCategory(c.id); if (id) { expand(c.id); nav(`/c/${id}`); } } },
    { label: 'Rename…', onClick: async () => { const name = await prompt('Rename category', 'Name', c.name); if (name) void run(() => api.patch(`/categories/${c.id}`, { name })); } },
    { label: 'Icon…', onClick: async () => { const r = await pickIcon(c.icon); if (r) void run(() => api.patch(`/categories/${c.id}`, { icon: r.icon })); } },
    { label: 'Settings and fields…', onClick: () => void openCategorySettings(c.id) },
    { label: 'Move to top level', disabled: !c.parentId, onClick: () => void run(() => api.post(`/categories/${c.id}/move`, { parentId: null })) },
    { separator: true, label: '' },
    { label: 'Delete…', danger: true, onClick: () => void deleteCategory(c, () => nav('/inbox')) },
  ];
}

function CategoryNode({ c, all, depth, exp, onNavigate }: {
  c: Category; all: Category[]; depth: number; exp: ReturnType<typeof useExpanded>; onNavigate: () => void;
}) {
  const nav = useNavigate();
  const kids = all.filter((x) => x.parentId === c.id).sort((a, b) => a.position - b.position);
  const open = exp.isOpen(c.id);
  const [zone, setZone] = useState<Zone | null>(null);
  /** This category is the dragged one or lies inside it (can't drop a category into itself). */
  const insideOf = (id: number) => {
    let cur: Category | undefined = c;
    while (cur) { if (cur.id === id) return true; cur = all.find((x) => x.id === cur!.parentId); }
    return false;
  };
  const drop = dropProps(
    (d) => d.kind === 'item' || (d.kind === 'category' && !insideOf(d.id)),
    (d) => {
      const z = zone;
      setZone(null);
      if (d.kind === 'item') { void moveItem(d.id, { categoryId: c.id }); return; }
      if (z === 'into' || !z) { exp.expand(c.id); void run(() => api.post(`/categories/${d.id}/move`, { parentId: c.id })); return; }
      const sibs = all.filter((x) => x.parentId === c.parentId && x.id !== d.id).sort((a, b) => a.position - b.position);
      const before = z === 'before' ? c.id : sibs[sibs.findIndex((x) => x.id === c.id) + 1]?.id ?? null;
      void run(() => api.post(`/categories/${d.id}/move`, { parentId: c.parentId, beforeId: before }));
    },
    (over) => { if (!over) setZone(null); },
  );
  return (
    <li>
      <div
        className={`cat-row${zone ? ` drop-${zone}` : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        {...dragProps({ kind: 'category', id: c.id })}
        {...drop}
        onDragOver={(e) => { drop.onDragOver(e); const d = dragging(); if (d) setZone(d.kind === 'item' ? 'into' : zoneOf(e)); }}
        {...menuHandlers(() => categoryMenu(c, nav, exp.expand))}
      >
        <button className={`twisty${kids.length ? '' : ' empty'}`} onClick={() => exp.toggle(c.id)} aria-label={open ? 'Collapse' : 'Expand'} tabIndex={kids.length ? 0 : -1}>
          {kids.length ? <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} /> : null}
        </button>
        <NavLink to={`/c/${c.id}`} className="cat-link" onClick={onNavigate} draggable={false}>
          <span className="cat-icon" style={c.color ? { color: c.color } : undefined}>{c.icon || <Icon name="hash" size={15} />}</span>
          <span className="cat-name">{c.name}</span>
          {c.openCount > 0 && <span className="count">{c.openCount}</span>}
        </NavLink>
      </div>
      {open && kids.length > 0 && (
        <ul className="cat-tree">
          {kids.map((k) => <CategoryNode key={k.id} c={k} all={all} depth={depth + 1} exp={exp} onNavigate={onNavigate} />)}
        </ul>
      )}
    </li>
  );
}

export function Sidebar({ onNavigate, onQuickAdd }: { onNavigate: () => void; onQuickAdd: () => void }) {
  const { t } = useTranslation();
  const { data } = useCategories();
  const nav = useNavigate();
  const exp = useExpanded();
  const { me, logout } = useSession();
  const [q, setQ] = useState('');
  const [inboxOver, setInboxOver] = useState(false);
  const [rootOver, setRootOver] = useState(false);
  const [dated, setDated] = useState<{ today: number } | null>(null);
  const cats = data?.categories ?? [];
  const top = cats.filter((c) => !c.parentId).sort((a, b) => a.position - b.position);

  useEffect(() => {
    void api.get<{ items: unknown[] }>(`/items/dated?view=today&today=${todayIso()}`)
      .then((r) => setDated({ today: r.items.length })).catch(() => undefined);
  }, [data]);

  useEffect(() => {
    if (!me) return;
    const cfg = { nickname: me.nickname, settings: () => { nav('/settings'); onNavigate(); }, logout: () => void logout() };
    const w = window as unknown as UserMenuWindow;
    w.foappsUserMenuConfig = cfg;
    w.foappsUserMenu?.configure(cfg);
  }, [me, nav, onNavigate, logout]);

  return (
    <nav className="sidebar">
      <div className="side-head">
        {/* The icon goes to the inbox; the name opens the foapps app menu (foapps.com/switcher.js). */}
        <span className="brand">
          <a className="brand-mark" href="/inbox" aria-label="doHub" title="doHub"
            onClick={(e) => { e.preventDefault(); nav('/inbox'); onNavigate(); }}><Icon name="check" size={14} /></a>
          <a href="https://foapps.com/" className="brand-switch" data-foapps-switcher="" aria-haspopup="menu" title="Switch app">
            do<span className="hub">Hub</span><svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </a>
        </span>
        {/* The foapps user menu (foapps.com/usermenu.js), the same in every hub; this one only if that script is missing. */}
        <button className="foapps-avatar who" data-foapps-usermenu="" title={me?.nickname} onClick={(e) => {
          if (hasUserMenu()) return;
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openMenu(r.right, r.bottom + 4, [
            { label: t('nav.settings'), onClick: () => { nav('/settings'); onNavigate(); } },
            { label: t('nav.account'), onClick: () => void publicConfig().then((c) => window.open(`${c.foappsUrl}/account`, '_blank')) },
            { label: 'Bugs & ideas', onClick: () => openFeedback() },
            { separator: true, label: '' },
            { label: t('nav.logout'), onClick: () => void logout() },
          ], true);
        }}>{(me?.nickname ?? '?').slice(0, 1).toUpperCase()}</button>
      </div>

      <button className="add-task" onClick={onQuickAdd}><Icon name="plus-circle" size={18} />{t('nav.add')}</button>

      <form className="side-search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) { nav(`/search?q=${encodeURIComponent(q.trim())}`); onNavigate(); } }}>
        <Icon name="search" size={15} />
        <input type="search" placeholder={t('nav.search')} value={q} onChange={(e) => setQ(e.target.value)} />
      </form>

      <ul className="side-nav">
        <li>
          <NavLink to="/inbox" onClick={onNavigate} className={inboxOver ? 'drop-into' : ''}
            {...dropProps((d) => d.kind === 'item', (d) => void moveItem(d.id, { categoryId: null }), setInboxOver)}>
            <Icon name="inbox" size={17} />{t('nav.inbox')}{!!data?.inboxCount && <span className="count">{data.inboxCount}</span>}
          </NavLink>
        </li>
        <li><NavLink to="/today" onClick={onNavigate}><Icon name="calendar-today" size={17} />{t('nav.today')}{!!dated?.today && <span className="count hot">{dated.today}</span>}</NavLink></li>
        <li><NavLink to="/upcoming" onClick={onNavigate}><Icon name="calendar" size={17} />{t('nav.upcoming')}</NavLink></li>
      </ul>

      <div className={`side-section${rootOver ? ' drop-into' : ''}`}
        {...dropProps((d) => d.kind === 'category', (d) => void run(() => api.post(`/categories/${d.id}/move`, { parentId: null })), setRootOver)}>
        <span>{t('nav.categories')}</span>
        <button className="icon-btn small" title={t('nav.new_category')} onClick={async () => { const id = await addCategory(null); if (id) { nav(`/c/${id}`); onNavigate(); } }}>
          <Icon name="plus" size={16} />
        </button>
      </div>
      <ul className="cat-tree root">
        {top.map((c) => <CategoryNode key={c.id} c={c} all={cats} depth={0} exp={exp} onNavigate={onNavigate} />)}
        {!top.length && data && <li className="muted small pad-x">{t('nav.no_categories')}</li>}
      </ul>
    </nav>
  );
}

interface UserMenuWindow { foappsUserMenu?: { configure(c: object): void }; foappsUserMenuConfig?: object }
const hasUserMenu = () => !!(window as unknown as UserMenuWindow).foappsUserMenu;

/** The foapps quick form for a bug or idea (foapps.com/feedback.js in index.html); without it, the foapps page. */
function openFeedback() {
  const fb = (window as unknown as { foappsFeedback?: { open(): void } }).foappsFeedback;
  if (fb) fb.open();
  else void publicConfig().then((c) => window.open(`${c.foappsUrl}/feedback?new=1`, '_blank'));
}
