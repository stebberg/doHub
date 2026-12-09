import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ItemHit, ItemRow } from '@dohub/shared';
import { api } from '../lib/api';
import { dueClass, dueLabel, run, toast } from '../lib/data';
import { dragProps, dropProps, dragging, zoneOf, type Zone } from '../lib/dnd';
import { deleteItem, moveItem, toggleDone } from '../lib/actions';
import { menuHandlers, openMenu, type MenuItem } from './ContextMenu';
import { editDue } from './DatePicker';
import { Icon } from './Icon';

/** The round check button; done items show a check. */
export function CheckButton({ done, onToggle, small }: { done: boolean; onToggle: () => void; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className={`check${done ? ' done' : ''}${small ? ' small' : ''}`} disabled={busy} aria-label={done ? 'Mark as not done' : 'Mark as done'}
      onClick={async (e) => { e.stopPropagation(); setBusy(true); try { await onToggle(); } finally { setBusy(false); } }}>
      <Icon name="check" size={small ? 11 : 13} />
    </button>
  );
}

export function DueChip({ date, time, recurrence }: { date: string; time?: string | null; recurrence?: string | null }) {
  return (
    <span className={`due ${dueClass(date, time)}`} title={recurrence ? `Repeats ${recurrence}` : undefined}>
      <Icon name="calendar" size={12} />{dueLabel(date)}{time && ` ${time}`}{recurrence && <span className="repeat" aria-label={`repeats ${recurrence}`}>↻</span>}
    </span>
  );
}

export function itemMenu(it: ItemRow, nav: (to: string) => void): MenuItem[] {
  return [
    { label: 'Open', onClick: () => nav(`/i/${it.id}`) },
    { label: it.done ? 'Mark as not done' : 'Mark as done', onClick: () => void toggleDone(it.id, it.done) },
    { label: 'Due date…', onClick: () => void editDue(it) },
    ...(it.parentId ? [{ label: 'Make top item', onClick: () => void moveItem(it.id, { toTop: true }) }] : []),
    { label: 'Move to Inbox', disabled: !it.categoryId && !it.parentId, onClick: () => void moveItem(it.id, { categoryId: null }) },
    { separator: true, label: '' },
    { label: 'Delete…', danger: true, onClick: () => void deleteItem(it.id, it.title, it.subTotal) },
  ];
}

/** One item in a list: check, title, and what it holds (subitems, comments, files, due date). */
export function ItemRowView({ it, path, draggable = true, onDropOn }: {
  it: ItemRow; path?: string; draggable?: boolean;
  onDropOn?: (dragId: number, zone: Zone) => void;
}) {
  const nav = useNavigate();
  const [zone, setZone] = useState<Zone | null>(null);
  const drop = onDropOn ? dropProps((d) => d.kind === 'item' && d.id !== it.id, (d) => { const z = zone ?? 'into'; setZone(null); onDropOn(d.id, z); }, (o) => { if (!o) setZone(null); }) : {};
  return (
    <li
      className={`item-row${it.done ? ' is-done' : ''}${zone ? ` drop-${zone}` : ''}`}
      onClick={() => nav(`/i/${it.id}`)}
      {...(draggable ? dragProps({ kind: 'item', id: it.id }, it.title) : {})}
      {...drop}
      {...(onDropOn ? { onDragOver: (e: React.DragEvent) => { (drop as ReturnType<typeof dropProps>).onDragOver(e); if (dragging()?.kind === 'item' && dragging()?.id !== it.id) setZone(zoneOf(e)); } } : {})}
      {...menuHandlers(() => itemMenu(it, nav))}
    >
      <CheckButton done={it.done} onToggle={() => toggleDone(it.id, it.done)} />
      <div className="item-main">
        <a className="item-title" href={`/i/${it.id}`} onClick={(e) => { e.preventDefault(); }} draggable={false}>{it.title}</a>
        {(path || it.dueDate || it.subTotal > 0 || it.commentCount > 0 || it.fileCount > 0 || it.hasDescription) && (
          <div className="item-meta">
            {it.dueDate && !it.done && <DueChip date={it.dueDate} time={it.dueTime} recurrence={it.recurrence} />}
            {it.subTotal > 0 && <span title="Subitems done"><Icon name="subitems" size={13} />{it.subTotal - it.subOpen}/{it.subTotal}</span>}
            {it.commentCount > 0 && <span title="Comments"><Icon name="comment" size={13} />{it.commentCount}</span>}
            {it.fileCount > 0 && <span title="Files"><Icon name="paperclip" size={13} />{it.fileCount}</span>}
            {it.hasDescription && <span title="Has a description"><Icon name="text" size={13} /></span>}
            {path && <span className="path">{path}</span>}
          </div>
        )}
      </div>
      <button className="icon-btn row-more" aria-label="More" onClick={(e) => {
        e.stopPropagation();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openMenu(r.right, r.bottom + 2, itemMenu(it, nav), true);
      }}><Icon name="more" size={18} /></button>
    </li>
  );
}

/**
 * Items at one level (a category's top items, or an item's subitems), in order.
 * Drag a row between rows to reorder, onto a row to make it a subitem of that row.
 */
export function SortableItems({ items, place }: {
  items: ItemRow[];
  /** Where reordering happens: put the moved item among these siblings. */
  place: { categoryId: number | null } | { parentId: number };
}) {
  const onDropOn = (target: ItemRow) => (dragId: number, zone: Zone) => {
    if (zone === 'into') { void moveItem(dragId, { parentId: target.id }); return; }
    const ids = items.map((i) => i.id).filter((x) => x !== dragId);
    const at = ids.indexOf(target.id) + (zone === 'after' ? 1 : 0);
    const before = ids[at] ?? null;
    const local = items.some((i) => i.id === dragId);
    if (local) {
      ids.splice(at, 0, dragId);
      void run(() => api.put('/items/order', { ids }));
    } else {
      void moveItem(dragId, place, before);
    }
  };
  return (
    <ul className="item-list">
      {items.map((it) => <ItemRowView key={it.id} it={it} onDropOn={onDropOn(it)} />)}
    </ul>
  );
}

/** Items from different places (Today, Upcoming, search): no reordering, but each shows where it lives. */
export function HitList({ items }: { items: ItemHit[] }) {
  return <ul className="item-list">{items.map((it) => <ItemRowView key={it.id} it={it} path={it.path} />)}</ul>;
}

/**
 * Quick entry: type a title, Enter adds it and keeps the field open for the next one.
 * Esc (or an empty Enter) closes it.
 */
export function QuickAdd({ label, create, startOpen = false }: { label: string; create: (title: string) => Promise<unknown>; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) ref.current?.focus(); }, [open, busy]);
  if (!open) {
    return <button className="quick-add-btn" onClick={() => setOpen(true)}><Icon name="plus" size={16} />{label}</button>;
  }
  const submit = async (src = title) => {
    const lines = src.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) { setOpen(false); return; }
    setBusy(true);
    try {
      for (const l of lines) await create(l.slice(0, 500));
      setTitle('');
    } catch {
      toast('Could not add the item.', true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="quick-add" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <input ref={ref} value={title} placeholder="Title – Enter adds, then type the next" disabled={busy} maxLength={500}
        onChange={(e) => setTitle(e.target.value)}
        onPaste={(e) => {
          // Several lines pasted: one item per line.
          const text = e.clipboardData.getData('text');
          if (text.includes('\n')) { e.preventDefault(); void submit(text); }
        }}
        onKeyDown={(e) => { if (e.key === 'Escape') { setTitle(''); setOpen(false); } }}
        onBlur={() => { if (!title.trim()) setOpen(false); }} />
      <button className="btn small" disabled={busy || !title.trim()}>Add</button>
    </form>
  );
}
