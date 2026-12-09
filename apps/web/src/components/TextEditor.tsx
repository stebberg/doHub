import { useEffect, useRef, useState } from 'react';
import { Markdown } from '../lib/markdown';
import { Icon } from './Icon';

/** Wraps the selection in `before`/`after` (or inserts them around a placeholder). */
function wrap(ta: HTMLTextAreaElement, before: string, after = before, placeholder = 'text') {
  const { selectionStart: s, selectionEnd: e, value } = ta;
  const sel = value.slice(s, e) || placeholder;
  const next = value.slice(0, s) + before + sel + after + value.slice(e);
  return { next, start: s + before.length, end: s + before.length + sel.length };
}

/** Puts `prefix` at the start of every selected line (lists). */
function prefixLines(ta: HTMLTextAreaElement, prefix: string) {
  const { selectionStart: s, selectionEnd: e, value } = ta;
  const from = value.lastIndexOf('\n', s - 1) + 1;
  const block = value.slice(from, e);
  const done = block.split('\n').map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : prefix + l)).join('\n');
  return { next: value.slice(0, from) + done + value.slice(e), start: from, end: from + done.length };
}

/** A Markdown toolbar for a textarea. */
export function FormatBar({ taRef, onChange }: { taRef: React.RefObject<HTMLTextAreaElement | null>; onChange: (v: string) => void }) {
  const apply = (fn: (ta: HTMLTextAreaElement) => { next: string; start: number; end: number }) => {
    const ta = taRef.current;
    if (!ta) return;
    const r = fn(ta);
    onChange(r.next);
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(r.start, r.end); });
  };
  const btn = (icon: string, title: string, fn: (ta: HTMLTextAreaElement) => { next: string; start: number; end: number }) => (
    <button type="button" className="icon-btn small" title={title} onMouseDown={(e) => e.preventDefault()} onClick={() => apply(fn)}>
      <Icon name={icon} size={16} />
    </button>
  );
  return (
    <div className="format-bar">
      {btn('bold', 'Bold (Ctrl+B)', (ta) => wrap(ta, '**'))}
      {btn('italic', 'Italic (Ctrl+I)', (ta) => wrap(ta, '*'))}
      {btn('link', 'Link (Ctrl+K)', (ta) => linkify(ta))}
      {btn('list', 'Bulleted list', (ta) => prefixLines(ta, '- '))}
      <span className="muted small hint">Markdown</span>
    </div>
  );
}

function linkify(ta: HTMLTextAreaElement) {
  const { selectionStart: s, selectionEnd: e, value } = ta;
  const sel = value.slice(s, e);
  if (/^https?:\/\/\S+$/.test(sel)) {
    const next = `${value.slice(0, s)}[link](${sel})${value.slice(e)}`;
    return { next, start: s + 1, end: s + 5 };
  }
  const label = sel || 'text';
  const next = `${value.slice(0, s)}[${label}](https://)${value.slice(e)}`;
  const urlAt = s + label.length + 3;
  return { next, start: urlAt, end: urlAt + 8 };
}

/** Ctrl/Cmd + B / I / K in a Markdown textarea. */
export function formatKeys(e: React.KeyboardEvent<HTMLTextAreaElement>, onChange: (v: string) => void) {
  if (!(e.ctrlKey || e.metaKey)) return false;
  const key = e.key.toLowerCase();
  const ta = e.currentTarget;
  const r = key === 'b' ? wrap(ta, '**') : key === 'i' ? wrap(ta, '*') : key === 'k' ? linkify(ta) : null;
  if (!r) return false;
  e.preventDefault();
  onChange(r.next);
  requestAnimationFrame(() => ta.setSelectionRange(r.start, r.end));
  return true;
}

/** Grows a textarea with its content. */
export function useAutoHeight(ref: React.RefObject<HTMLTextAreaElement | null>, value: string, min = 80) {
  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(min, ta.scrollHeight + 2)}px`;
  }, [ref, value, min]);
}

/**
 * Shows Markdown with working links. A click on the text (not on a link) opens the editor;
 * leaving it (or Ctrl+Enter) saves, Esc throws the change away.
 */
export function DescriptionEditor({ value, onSave, placeholder = 'Add a description…' }: {
  value: string | null; onSave: (v: string | null) => Promise<unknown>; placeholder?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? '');
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(ref, draft, 120);
  useEffect(() => { if (!editing) setDraft(value ?? ''); }, [value, editing]);
  useEffect(() => { if (editing) { const ta = ref.current; ta?.focus(); ta?.setSelectionRange(ta.value.length, ta.value.length); } }, [editing]);

  const save = async () => {
    setEditing(false);
    const next = draft.trim() ? draft.replace(/\s+$/, '') : null;
    if (next !== (value ?? null)) await onSave(next);
  };

  if (!editing) {
    return (
      <div className={`desc-view${value?.trim() ? '' : ' empty'}`} role="button" tabIndex={0}
        onClick={(e) => {
          // Links stay links; text selection (copying) must not open the editor either.
          if ((e.target as HTMLElement).closest('a') || window.getSelection()?.toString()) return;
          setEditing(true);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); setEditing(true); } }}>
        {value?.trim() ? <Markdown text={value} /> : <span className="muted">{placeholder}</span>}
      </div>
    );
  }
  return (
    <div className="desc-edit">
      <FormatBar taRef={ref} onChange={setDraft} />
      <textarea ref={ref} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => void save()}
        onKeyDown={(e) => {
          if (formatKeys(e, setDraft)) return;
          if (e.key === 'Escape') { e.preventDefault(); setDraft(value ?? ''); setEditing(false); }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); }
        }} />
      <div className="muted small">Click outside or Ctrl+Enter to save · Esc to cancel</div>
    </div>
  );
}
