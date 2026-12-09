import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ItemField, TreeNode } from '@dohub/shared';
import { api } from '../lib/api';
import { run, useLoad } from '../lib/data';
import { dragProps, dropProps, dragging, zoneOf, type Zone } from '../lib/dnd';
import { moveItem, toggleDone } from '../lib/actions';
import { CheckButton } from './ItemList';
import { Icon } from './Icon';

// ---- Custom fields ----

function FieldInput({ f, save }: { f: ItemField; save: (v: string | null) => void }) {
  const [v, setV] = useState(f.value ?? '');
  useEffect(() => setV(f.value ?? ''), [f.value]);
  const commit = (next = v) => { if ((next || null) !== (f.value || null)) save(next.trim() ? next : null); };
  switch (f.type) {
    case 'checkbox':
      return <input type="checkbox" checked={f.value === '1'} onChange={(e) => save(e.target.checked ? '1' : null)} />;
    case 'select':
      return (
        <select value={v} onChange={(e) => { setV(e.target.value); commit(e.target.value); }}>
          <option value="">–</option>
          {(f.options ?? []).map((o) => <option key={o}>{o}</option>)}
          {v && !(f.options ?? []).includes(v) && <option>{v}</option>}
        </select>
      );
    case 'date':
      return <input type="date" value={v} onChange={(e) => { setV(e.target.value); commit(e.target.value); }} />;
    case 'url':
      return (
        <div className="row grow">
          <input type="url" value={v} placeholder="https://" onChange={(e) => setV(e.target.value)} onBlur={() => commit()} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
          {/^https?:\/\//.test(v) && <a className="icon-btn small" href={v} target="_blank" rel="noopener noreferrer" title="Open"><Icon name="link" size={15} /></a>}
        </div>
      );
    default:
      return <input type={f.type === 'number' ? 'number' : 'text'} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => commit()}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
  }
}

/** The category's fields, then values kept from categories the item has left. */
export function FieldsForm({ itemId, fields }: { itemId: number; fields: ItemField[] }) {
  if (!fields.length) return null;
  const save = (fid: number) => (value: string | null) => void run(() => api.patch(`/items/${itemId}`, { values: { [fid]: value } }));
  const own = fields.filter((f) => !f.foreign);
  const kept = fields.filter((f) => f.foreign);
  return (
    <div className="fields">
      {own.map((f) => (
        <label key={f.id} className="field-row"><span>{f.name}</span><FieldInput f={f} save={save(f.id)} /></label>
      ))}
      {kept.length > 0 && <div className="muted small kept-head">Kept from other categories</div>}
      {kept.map((f) => (
        <label key={f.id} className="field-row kept" title={`From “${f.categoryName}”`}>
          <span>{f.name}</span>
          <div className="row"><FieldInput f={f} save={save(f.id)} />
          <button type="button" className="icon-btn small" title="Remove this value" onClick={(e) => { e.preventDefault(); save(f.id)(null); }}><Icon name="x" size={14} /></button></div>
        </label>
      ))}
    </div>
  );
}

// ---- Tree of all subitems ----

function TreeBranch({ nodes, parentId, rootId, depth }: { nodes: TreeNode[]; parentId: number; rootId: number; depth: number }) {
  const kids = nodes.filter((n) => n.parentId === parentId).sort((a, b) => a.position - b.position);
  return <ul className="sub-tree">{kids.map((n) => <TreeLeaf key={n.id} n={n} nodes={nodes} rootId={rootId} depth={depth} siblings={kids} />)}</ul>;
}

function TreeLeaf({ n, nodes, rootId, depth, siblings }: { n: TreeNode; nodes: TreeNode[]; rootId: number; depth: number; siblings: TreeNode[] }) {
  const nav = useNavigate();
  const [zone, setZone] = useState<Zone | null>(null);
  const [open, setOpen] = useState(true);
  const hasKids = nodes.some((x) => x.parentId === n.id);
  /** The dragged item is this one or one of its parents. */
  const inside = (id: number) => {
    let cur: TreeNode | undefined = n;
    while (cur) { if (cur.id === id) return true; cur = nodes.find((x) => x.id === cur!.parentId); }
    return false;
  };
  const drop = dropProps((d) => d.kind === 'item' && !inside(d.id), (d) => {
    const z = zone ?? 'into';
    setZone(null);
    if (z === 'into') { void moveItem(d.id, { parentId: n.id }); return; }
    const rest = siblings.filter((s) => s.id !== d.id);
    const before = z === 'before' ? n.id : rest[rest.findIndex((s) => s.id === n.id) + 1]?.id ?? null;
    void moveItem(d.id, { parentId: n.parentId ?? rootId }, before);
  }, (o) => { if (!o) setZone(null); });
  return (
    <li>
      <div className={`tree-node${n.done ? ' is-done' : ''}${zone ? ` drop-${zone}` : ''}`} style={{ paddingLeft: depth * 18 }}
        {...dragProps({ kind: 'item', id: n.id }, n.title)} {...drop}
        onDragOver={(e) => { drop.onDragOver(e); const d = dragging(); if (d?.kind === 'item' && !inside(d.id)) setZone(zoneOf(e)); }}
        onClick={() => nav(`/i/${n.id}`)}>
        <button className={`twisty${hasKids ? '' : ' empty'}`} onClick={(e) => { e.stopPropagation(); setOpen(!open); }} tabIndex={hasKids ? 0 : -1}>
          {hasKids && <Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} />}
        </button>
        <CheckButton small done={n.done} onToggle={() => toggleDone(n.id, n.done)} />
        <span className="tree-title">{n.title}</span>
      </div>
      {open && hasKids && <TreeBranch nodes={nodes} parentId={n.id} rootId={rootId} depth={depth + 1} />}
    </li>
  );
}

/** Every subitem below an item as a tree; drag to reorder, onto another to nest, or onto the heading for the top level. */
export function SubTree({ itemId }: { itemId: number }) {
  const { data } = useLoad(() => api.get<{ nodes: TreeNode[] }>(`/items/${itemId}/tree`), [itemId]);
  const [over, setOver] = useState(false);
  if (!data) return <p className="muted small">…</p>;
  if (!data.nodes.length) return <p className="muted small">No subitems yet.</p>;
  return (
    <div className="tree-box">
      <div className={`tree-root-drop muted small${over ? ' drop-into' : ''}`}
        {...dropProps((d) => d.kind === 'item' && d.id !== itemId, (d) => void moveItem(d.id, { parentId: itemId }), setOver)}>
        Drop here to make it a direct subitem
      </div>
      <TreeBranch nodes={data.nodes} parentId={itemId} rootId={itemId} depth={0} />
    </div>
  );
}
