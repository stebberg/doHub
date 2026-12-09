import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { ItemRow } from '@dohub/shared';
import { api } from '../lib/api';
import { run, useCategories, useLoad } from '../lib/data';
import { QuickAdd, SortableItems } from '../components/ItemList';
import { categoryMenu } from '../components/Sidebar';
import { openMenu } from '../components/ContextMenu';
import { Icon } from '../components/Icon';

/** A category's items (or the Inbox): open ones in order, done ones on request. */
export default function ListPage({ inbox }: { inbox?: boolean }) {
  const params = useParams();
  const categoryId = inbox ? null : Number(params.id);
  const key = inbox ? 'inbox' : String(categoryId);
  const nav = useNavigate();
  const { data: cats } = useCategories();
  const cat = cats?.categories.find((c) => c.id === categoryId);
  const kids = cats?.categories.filter((c) => c.parentId === categoryId && categoryId).sort((a, b) => a.position - b.position) ?? [];
  const { data } = useLoad(() => api.get<{ items: ItemRow[]; doneCount: number }>(`/items?category=${key}`), [key]);
  const [showDone, setShowDone] = useState(false);
  const done = useLoad(() => (showDone ? api.get<{ items: ItemRow[] }>(`/items?category=${key}&done=1`) : Promise.resolve({ items: [] })), [key, showDone]);
  useEffect(() => { setShowDone(false); }, [key]);
  const title = inbox ? 'Inbox' : cat?.name ?? '';
  useEffect(() => { document.title = `${title || 'doHub'} · doHub`; }, [title]);

  if (!inbox && cats && !cat) return <main className="main"><p className="pad muted">This category doesn't exist (any more).</p></main>;
  return (
    <main className="main">
      <header className="list-head">
        <h1>{inbox ? <Icon name="inbox" size={22} /> : <span className="head-icon">{cat?.icon || '#'}</span>}{title}</h1>
        {cat && (
          <button className="icon-btn" aria-label="Category menu" onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            openMenu(r.right, r.bottom + 2, categoryMenu(cat, nav, () => undefined), true);
          }}><Icon name="more" size={20} /></button>
        )}
      </header>
      {kids.length > 0 && (
        <div className="sub-cats">
          {kids.map((k) => (
            <button key={k.id} className="chip" onClick={() => nav(`/c/${k.id}`)}>{k.icon || '#'} {k.name}{k.openCount > 0 && <span className="muted"> {k.openCount}</span>}</button>
          ))}
        </div>
      )}
      {data && (
        <>
          <SortableItems items={data.items} place={{ categoryId }} />
          {!data.items.length && <p className="empty-note muted">{inbox ? 'Nothing in the Inbox. ✨' : 'No open items here.'}</p>}
          <QuickAdd label="Add item" startOpen={!data.items.length && !data.doneCount}
            create={(title) => run(() => api.post('/items', { title, categoryId }))} />
          {data.doneCount > 0 && (
            <div className="done-block">
              <button className="link-btn small muted" onClick={() => setShowDone(!showDone)}>
                <Icon name={showDone ? 'chevron-down' : 'chevron-right'} size={14} />{data.doneCount} done
              </button>
              {showDone && done.data && <SortableItems items={done.data.items} place={{ categoryId }} />}
            </div>
          )}
        </>
      )}
    </main>
  );
}
