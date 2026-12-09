import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { ItemDetail } from '@dohub/shared';
import { api } from '../lib/api';
import { run, useCategories, useLoad } from '../lib/data';
import { deleteItem, moveItem, toggleDone } from '../lib/actions';
import { CheckButton, DueChip, QuickAdd, SortableItems, itemMenu } from '../components/ItemList';
import { DescriptionEditor } from '../components/TextEditor';
import { FieldsForm, SubTree } from '../components/ItemParts';
import { FileDrop, FileGrid } from '../components/Files';
import { Comments } from '../components/Comments';
import { editDue } from '../components/DatePicker';
import { openMenu } from '../components/ContextMenu';
import { Icon } from '../components/Icon';

function TitleEditor({ item }: { item: ItemDetail }) {
  const [v, setV] = useState(item.title);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setV(item.title), [item.title]);
  useEffect(() => { const ta = ref.current; if (ta) { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`; } }, [v]);
  const save = () => {
    const t = v.replace(/\s+/g, ' ').trim();
    if (!t) { setV(item.title); return; }
    if (t !== item.title) void run(() => api.patch(`/items/${item.id}`, { title: t }));
  };
  return (
    <textarea ref={ref} className={`title-edit${item.done ? ' is-done' : ''}`} rows={1} value={v} maxLength={500}
      onChange={(e) => setV(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } if (e.key === 'Escape') { setV(item.title); (e.target as HTMLTextAreaElement).blur(); } }} />
  );
}

/** One item: title, description, fields, subitems, files and comments. Subitems open the same view. */
export default function ItemPage() {
  const id = Number(useParams().id);
  const nav = useNavigate();
  const { data, error } = useLoad(() => api.get<{ item: ItemDetail }>(`/items/${id}`), [id]);
  const { data: cats } = useCategories();
  const [tree, setTree] = useState(() => { try { return localStorage.getItem('dohub.subtree') === '1'; } catch { return false; } });
  const [showDone, setShowDone] = useState(true);
  const it = data?.item;
  useEffect(() => { if (it) document.title = `${it.title} · doHub`; }, [it]);

  if (error && !it) return <main className="main"><p className="pad muted">This item doesn't exist (any more).</p></main>;
  if (!it) return <main className="main"><p className="pad muted">…</p></main>;

  const cat = cats?.categories.find((c) => c.id === it.categoryId);
  const catChain: { id: number; name: string; icon: string | null }[] = [];
  for (let c = cat; c && catChain.length < 20; c = cats?.categories.find((x) => x.id === c!.parentId)) catChain.unshift(c);
  const openKids = it.children.filter((c) => !c.done);
  const doneKids = it.children.filter((c) => c.done);
  const toggleTree = () => { setTree(!tree); try { localStorage.setItem('dohub.subtree', tree ? '0' : '1'); } catch { /* ignore */ } };

  return (
    <main className="main item-page">
      <nav className="crumbs">
        {catChain.length
          ? catChain.map((c) => <Link key={c.id} to={`/c/${c.id}`}>{c.icon ? `${c.icon} ` : ''}{c.name}</Link>)
          : <Link to="/inbox">Inbox</Link>}
        {it.ancestors.map((a) => <Link key={a.id} to={`/i/${a.id}`} className={a.done ? 'is-done' : ''}>{a.title}</Link>)}
      </nav>

      <header className="item-head">
        <CheckButton done={it.done} onToggle={() => toggleDone(it.id, it.done)} />
        <TitleEditor item={it} />
        <button className="icon-btn" aria-label="More" onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openMenu(r.right, r.bottom + 2, itemMenu(it, nav).filter((m) => m.label !== 'Open').map((m) => (m.label === 'Delete…'
            ? { ...m, onClick: async () => { if (await deleteItem(it.id, it.title, it.subTotal)) nav(it.parentId ? `/i/${it.parentId}` : it.categoryId ? `/c/${it.categoryId}` : '/inbox'); } }
            : m)), true);
        }}><Icon name="more" size={20} /></button>
      </header>

      <div className="item-props">
        <button className="prop" onClick={() => void editDue(it)}>
          {it.dueDate ? <DueChip date={it.dueDate} time={it.dueTime} /> : <span className="muted"><Icon name="calendar" size={14} /> Due date</span>}
        </button>
        {it.recurrence && <span className="prop repeat-chip" title="Completing it moves it to the next date">↻ {it.recurrence}</span>}
        {it.done && it.doneAt && <span className="muted small">Done {new Date(it.doneAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
        {it.parentId && <button className="prop muted small" onClick={() => void moveItem(it.id, { toTop: true })}>Make top item</button>}
      </div>

      <section className="item-section">
        <DescriptionEditor value={it.description} onSave={(v) => run(() => api.patch(`/items/${it.id}`, { description: v }))} />
      </section>

      <FieldsForm itemId={it.id} fields={it.fields} />

      <section className="item-section">
        <div className="section-head">
          <h3>Subitems{it.subTotal > 0 && <span className="muted"> {it.subTotal - it.subOpen}/{it.subTotal}</span>}</h3>
          <button className={`icon-btn small${tree ? ' on' : ''}`} title={tree ? 'Show as list' : 'Show all levels as a tree'} onClick={toggleTree}>
            <Icon name={tree ? 'list' : 'tree'} size={16} />
          </button>
        </div>
        {tree ? <SubTree itemId={it.id} /> : (
          <>
            <SortableItems items={openKids} place={{ parentId: it.id }} />
            {doneKids.length > 0 && (
              <>
                <button className="link-btn small muted" onClick={() => setShowDone(!showDone)}>{showDone ? 'Hide' : 'Show'} {doneKids.length} done</button>
                {showDone && <SortableItems items={doneKids} place={{ parentId: it.id }} />}
              </>
            )}
          </>
        )}
        <QuickAdd label="Add subitems" create={(title) => run(() => api.post('/items', { title, parentId: it.id }))} />
      </section>

      <section className="item-section">
        <div className="section-head"><h3>Files{it.files.length > 0 && <span className="muted"> {it.files.length}</span>}</h3></div>
        <FileGrid files={it.files} />
        <FileDrop itemId={it.id} />
      </section>

      <section className="item-section">
        <div className="section-head"><h3>Comments{it.comments.length > 0 && <span className="muted"> {it.comments.length}</span>}</h3></div>
        <Comments itemId={it.id} comments={it.comments} />
      </section>

      <p className="muted small item-dates">
        Created {new Date(it.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
        {' · '}changed {new Date(it.updatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
      </p>
    </main>
  );
}
