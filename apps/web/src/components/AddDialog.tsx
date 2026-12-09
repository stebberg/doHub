import { useState } from 'react';
import type { Category } from '@dohub/shared';
import { api } from '../lib/api';
import { addDays, run, todayIso } from '../lib/data';
import { Modal, openDialog } from './Dialogs';

function indentList(cats: Category[], parentId: number | null = null, depth = 0): { c: Category; depth: number }[] {
  return cats.filter((c) => c.parentId === parentId).sort((a, b) => a.position - b.position)
    .flatMap((c) => [{ c, depth }, ...indentList(cats, c.id, depth + 1)]);
}

function AddBody({ categoryId, done }: { categoryId: number | null; done: (v: number | null) => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [cat, setCat] = useState(categoryId ? String(categoryId) : '');
  const [due, setDue] = useState('');
  const [time, setTime] = useState('');
  const [cats, setCats] = useState<Category[] | null>(null);
  if (!cats) void api.get<{ categories: Category[] }>('/categories').then((r) => setCats(r.categories));
  const submit = async () => {
    const r = await run(() => api.post<{ item: { id: number } }>('/items', {
      title, description: description.trim() || null, categoryId: cat ? Number(cat) : null, dueDate: due || null, dueTime: due && time ? time : null,
    }));
    if (r) done(r.item.id);
  };
  return (
    <Modal title="Add item" onClose={() => done(null)} wide>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void submit(); }}>
        <input autoFocus placeholder="Title" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
        <textarea placeholder="Description (optional, Markdown)" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        <div className="row wrap">
          <select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">📥 Inbox</option>
            {indentList(cats ?? []).map(({ c, depth }) => <option key={c.id} value={c.id}>{'  '.repeat(depth)}{c.icon ?? '#'} {c.name}</option>)}
          </select>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date" />
          {due && <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" />}
          <button type="button" className="btn secondary small" onClick={() => setDue(todayIso())}>Today</button>
          <button type="button" className="btn secondary small" onClick={() => setDue(addDays(todayIso(), 1))}>Tomorrow</button>
        </div>
        <div className="row end">
          <button type="button" className="btn secondary" onClick={() => done(null)}>Cancel</button>
          <button className="btn" disabled={!title.trim()}>Add</button>
        </div>
      </form>
    </Modal>
  );
}

export const openAddDialog = (categoryId: number | null) => openDialog<number>((done) => <AddBody categoryId={categoryId} done={done} />);
