import { useState } from 'react';
import { fieldTypes, type Category, type Field, type FieldType } from '@dohub/shared';
import { api } from '../lib/api';
import { run, useLoad } from '../lib/data';
import { confirmDialog, Modal, openDialog, pickIcon } from './Dialogs';
import { Icon } from './Icon';

const COLORS = ['#db4035', '#ff9933', '#fad000', '#7ecc49', '#299438', '#14aaf5', '#4073ff', '#884dff', '#eb96eb', '#808080'];
const TYPE_LABEL: Record<FieldType, string> = { text: 'Text', number: 'Number', date: 'Date', url: 'Link', checkbox: 'Checkbox', select: 'Choice' };

function FieldRow({ f, first, last, move }: { f: Field; first: boolean; last: boolean; move: (dir: -1 | 1) => void }) {
  const [name, setName] = useState(f.name);
  const [options, setOptions] = useState((f.options ?? []).join(', '));
  const patch = (body: Record<string, unknown>) => void run(() => api.patch(`/fields/${f.id}`, body));
  return (
    <li className="field-def">
      <div className="row">
        <input className="grow" value={name} maxLength={100} onChange={(e) => setName(e.target.value)}
          onBlur={() => { if (name.trim() && name !== f.name) patch({ name }); }} />
        <select value={f.type} onChange={(e) => patch({ type: e.target.value })}>
          {fieldTypes.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        <button className="icon-btn small" disabled={first} title="Up" onClick={() => move(-1)}>↑</button>
        <button className="icon-btn small" disabled={last} title="Down" onClick={() => move(1)}>↓</button>
        <button className="icon-btn small" title="Delete field" onClick={async () => {
          if (await confirmDialog(`Delete the field “${f.name}” and its value on every item?`)) void run(() => api.del(`/fields/${f.id}`));
        }}><Icon name="trash" size={15} /></button>
      </div>
      {f.type === 'select' && (
        <input className="small" placeholder="Choices, separated by commas" value={options} onChange={(e) => setOptions(e.target.value)}
          onBlur={() => patch({ options: options.split(',').map((o) => o.trim()).filter(Boolean) })} />
      )}
    </li>
  );
}

function SettingsBody({ id, done }: { id: number; done: (v: null) => void }) {
  const cats = useLoad(() => api.get<{ categories: Category[] }>('/categories'), []);
  const fields = useLoad(() => api.get<{ fields: Field[] }>(`/categories/${id}/fields`), [id]);
  const c = cats.data?.categories.find((x) => x.id === id);
  const [name, setName] = useState<string | null>(null);
  const [newField, setNewField] = useState('');
  const [newType, setNewType] = useState<FieldType>('text');
  if (!c) return <Modal title="Category" onClose={() => done(null)}><p className="muted">…</p></Modal>;
  const list = fields.data?.fields ?? [];
  const move = (i: number, dir: -1 | 1) => {
    const ids = list.map((f) => f.id);
    [ids[i], ids[i + dir]] = [ids[i + dir]!, ids[i]!];
    void run(() => api.put(`/categories/${id}/fields/order`, { ids }));
  };
  return (
    <Modal title="Category settings" onClose={() => done(null)} wide>
      <div className="row">
        <button className="icon-btn big-icon" title="Icon" onClick={async () => { const r = await pickIcon(c.icon); if (r) void run(() => api.patch(`/categories/${id}`, { icon: r.icon })); }}>
          {c.icon || '#'}
        </button>
        <input className="grow" value={name ?? c.name} maxLength={200} onChange={(e) => setName(e.target.value)}
          onBlur={() => { if (name?.trim() && name !== c.name) void run(() => api.patch(`/categories/${id}`, { name })); }} />
      </div>
      <div className="colors">
        {COLORS.map((col) => (
          <button key={col} className={`color${c.color === col ? ' on' : ''}`} style={{ background: col }} aria-label={col}
            onClick={() => void run(() => api.patch(`/categories/${id}`, { color: c.color === col ? null : col }))} />
        ))}
      </div>
      <div className="stack">
        <div>
          <h3>Custom fields</h3>
          <p className="muted small">Every item in “{c.name}” and its subcategories gets these fields. An item that moves elsewhere keeps the values it has.</p>
        </div>
        <ul className="list">
          {list.map((f, i) => <FieldRow key={`${f.id}-${f.type}-${f.name}`} f={f} first={i === 0} last={i === list.length - 1} move={(d) => move(i, d)} />)}
        </ul>
        <form className="row" onSubmit={async (e) => {
          e.preventDefault();
          if (!newField.trim()) return;
          if (await run(() => api.post(`/categories/${id}/fields`, { name: newField, type: newType }))) setNewField('');
        }}>
          <input className="grow" placeholder="New field, e.g. JiraNo" value={newField} maxLength={100} onChange={(e) => setNewField(e.target.value)} />
          <select value={newType} onChange={(e) => setNewType(e.target.value as FieldType)}>
            {fieldTypes.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
          <button className="btn" disabled={!newField.trim()}>Add</button>
        </form>
      </div>
    </Modal>
  );
}

export const openCategorySettings = (id: number) => openDialog<null>((done) => <SettingsBody id={id} done={done} />);
