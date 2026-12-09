import { useEffect } from 'react';
import type { ItemHit } from '@dohub/shared';
import { api } from '../lib/api';
import { addDays, dueLabel, run, todayIso, useLoad } from '../lib/data';
import { HitList, QuickAdd } from '../components/ItemList';
import { Icon } from '../components/Icon';

/** Today (with overdue) or Upcoming, grouped by day. */
export default function DatedPage({ view }: { view: 'today' | 'upcoming' }) {
  const today = todayIso();
  const { data } = useLoad(() => api.get<{ items: ItemHit[] }>(`/items/dated?view=${view}&today=${today}`), [view, today]);
  useEffect(() => { document.title = `${view === 'today' ? 'Today' : 'Upcoming'} · doHub`; }, [view]);
  const groups = new Map<string, ItemHit[]>();
  for (const it of data?.items ?? []) {
    const key = it.dueDate! < today ? 'overdue' : it.dueDate!;
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  const heading = (k: string) => {
    if (k === 'overdue') return 'Overdue';
    const [y, m, d] = k.split('-').map(Number) as [number, number, number];
    const full = new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    const label = dueLabel(k);
    return label === 'Today' || label === 'Tomorrow' ? `${label} · ${full}` : full;
  };
  return (
    <main className="main">
      <header className="list-head">
        <h1><Icon name={view === 'today' ? 'calendar-today' : 'calendar'} size={22} />{view === 'today' ? 'Today' : 'Upcoming'}</h1>
      </header>
      {data && !data.items.length && <p className="empty-note muted">{view === 'today' ? 'Nothing due today. 🎉' : 'Nothing planned ahead.'}</p>}
      {[...groups].map(([k, list]) => (
        <section key={k} className={`day-group${k === 'overdue' ? ' overdue' : ''}`}>
          <h2>{heading(k)}</h2>
          <HitList items={list} />
        </section>
      ))}
      <QuickAdd label={view === 'today' ? 'Add item for today' : 'Add item for tomorrow'}
        create={(title) => run(() => api.post('/items', { title, dueDate: view === 'today' ? today : addDays(today, 1) }))} />
    </main>
  );
}
