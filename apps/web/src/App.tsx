import { useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { foappsLogin, loginLooping, useSession } from './lib/session';
import { dismissToast, useToast } from './lib/data';
import { Sidebar } from './components/Sidebar';
import { ContextMenuHost } from './components/ContextMenu';
import { openAddDialog } from './components/AddDialog';
import { Icon } from './components/Icon';
import { useBackgroundSync } from './lib/background';
import ListPage from './pages/ListPage';
import ItemPage from './pages/ItemPage';
import DatedPage from './pages/DatedPage';
import SearchPage from './pages/SearchPage';
import SettingsPage from './pages/SettingsPage';
import PairPage from './pages/PairPage';

function RequireAuth({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { me, loading, error } = useSession();
  const looping = !loading && !me && !error && loginLooping();
  // Not logged in: log in on foapps.com (one account for all foapps apps), which sends you back here.
  useEffect(() => { if (!loading && !me && !error && !looping) void foappsLogin(); }, [loading, me, error, looping]);
  if (!me && (error || looping)) {
    return (
      <div className="stack center" style={{ marginTop: '25vh', maxWidth: 520, marginInline: 'auto', padding: 16 }}>
        <p>{error ? t('errors.session_blocked', { status: error.status, type: error.type }) : t('errors.login_loop')}</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button className="btn" onClick={() => { try { sessionStorage.removeItem('dohub.loginBounces'); } catch { /* ignore */ } location.reload(); }}>{t('errors.try_again')}</button>
        </div>
      </div>
    );
  }
  if (!me) return <div className="loading">…</div>;
  return <>{children}</>;
}

function Toast() {
  const toast = useToast();
  if (!toast) return null;
  return <div className={`toast${toast.error ? ' error' : ''}`} role="status" onClick={dismissToast}>{toast.text}</div>;
}

function Shell() {
  const [drawer, setDrawer] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const inCat = useMatch('/c/:id');
  useBackgroundSync();
  useEffect(() => setDrawer(false), [loc.pathname]);
  const quickAdd = async () => {
    setDrawer(false);
    const id = await openAddDialog(inCat ? Number(inCat.params.id) : null);
    if (id && !inCat && loc.pathname !== '/inbox') nav(`/i/${id}`);
  };
  // "q" anywhere (not while typing) adds an item, like in Todoist.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== 'q' || e.ctrlKey || e.metaKey || e.altKey || el.closest('input, textarea, select, [contenteditable]') || document.querySelector('.modal')) return;
      e.preventDefault();
      void quickAdd();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className={`shell${drawer ? ' drawer-open' : ''}`}>
      <Sidebar onNavigate={() => setDrawer(false)} onQuickAdd={() => void quickAdd()} />
      <div className="drawer-backdrop" onClick={() => setDrawer(false)} />
      <div className="content">
        <div className="mobile-bar">
          <button className="icon-btn" aria-label="Menu" onClick={() => setDrawer(true)}><Icon name="menu" size={20} /></button>
          <span className="grow" />
          <button className="icon-btn" aria-label="Add item" onClick={() => void quickAdd()}><Icon name="plus" size={20} /></button>
        </div>
        <Routes>
          <Route path="/inbox" element={<ListPage inbox />} />
          <Route path="/today" element={<DatedPage view="today" />} />
          <Route path="/upcoming" element={<DatedPage view="upcoming" />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/pair" element={<PairPage />} />
          <Route path="/c/:id" element={<ListPage />} />
          <Route path="/i/:id" element={<ItemPage />} />
          <Route path="*" element={<Navigate to="/inbox" replace />} />
        </Routes>
      </div>
      <ContextMenuHost />
      <Toast />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <RequireAuth><Shell /></RequireAuth>
    </BrowserRouter>
  );
}
