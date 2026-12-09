import { useRef, useState } from 'react';
import type { Comment } from '@dohub/shared';
import { api } from '../lib/api';
import { run } from '../lib/data';
import { Markdown } from '../lib/markdown';
import { confirmDialog } from './Dialogs';
import { FileGrid, uploadAll } from './Files';
import { FormatBar, formatKeys, useAutoHeight } from './TextEditor';
import { Icon } from './Icon';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function CommentView({ c }: { c: Comment }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.body);
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(ref, draft, 60);
  const save = async () => { if (await run(() => api.patch(`/comments/${c.id}`, { body: draft }))) setEditing(false); };
  return (
    <li className="comment">
      <div className="comment-head">
        <span className="muted small">{when(c.createdAt)}{c.updatedAt !== c.createdAt && new Date(c.updatedAt).getTime() - new Date(c.createdAt).getTime() > 60_000 ? ' · edited' : ''}</span>
        <span className="grow" />
        {!editing && <button className="icon-btn small" title="Edit" onClick={() => { setDraft(c.body); setEditing(true); }}><Icon name="edit" size={15} /></button>}
        <button className="icon-btn small" title="Delete" onClick={async () => { if (await confirmDialog('Delete this comment and its files?')) void run(() => api.del(`/comments/${c.id}`)); }}>
          <Icon name="trash" size={15} />
        </button>
      </div>
      {editing ? (
        <div className="desc-edit">
          <FormatBar taRef={ref} onChange={setDraft} />
          <textarea ref={ref} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (formatKeys(e, setDraft)) return; if (e.key === 'Escape') setEditing(false); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void save(); }} />
          <div className="row end">
            <button className="btn secondary small" onClick={() => setEditing(false)}>Cancel</button>
            <button className="btn small" onClick={() => void save()}>Save</button>
          </div>
        </div>
      ) : c.body.trim() ? <Markdown text={c.body} /> : null}
      <FileGrid files={c.files} />
    </li>
  );
}

/** The comments of an item, oldest first, and a box to write a new one (with files). */
export function Comments({ itemId, comments }: { itemId: number; comments: Comment[] }) {
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  useAutoHeight(ref, body, 60);

  const send = async () => {
    if (!body.trim() && !files.length) return;
    setBusy('Saving…');
    const r = await run(() => api.post<{ id: number }>(`/items/${itemId}/comments`, { body: body.trim() }));
    if (r) {
      if (files.length) await uploadAll({ commentId: r.id }, files, setBusy);
      setBody('');
      setFiles([]);
    }
    setBusy(null);
  };

  return (
    <div className="comments">
      <ul className="comment-list">{comments.map((c) => <CommentView key={c.id} c={c} />)}</ul>
      <div className="comment-new"
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setFiles((f) => [...f, ...e.dataTransfer.files]); } }}>
        <FormatBar taRef={ref} onChange={setBody} />
        <textarea ref={ref} placeholder="Write a comment… (Ctrl+Enter to send)" value={body} disabled={!!busy}
          onChange={(e) => setBody(e.target.value)}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); setFiles((f) => [...f, ...e.clipboardData.files]); } }}
          onKeyDown={(e) => { if (formatKeys(e, setBody)) return; if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
        {files.length > 0 && (
          <ul className="pending-files">
            {files.map((f, i) => (
              <li key={i}><Icon name="paperclip" size={13} />{f.name}
                <button className="icon-btn small" aria-label="Remove" onClick={() => setFiles(files.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="row">
          <input ref={pick} type="file" multiple hidden onChange={(e) => { if (e.target.files) setFiles([...files, ...e.target.files]); e.target.value = ''; }} />
          <button className="icon-btn" title="Attach files" onClick={() => pick.current?.click()}><Icon name="paperclip" size={17} /></button>
          <span className="grow muted small">{busy}</span>
          <button className="btn small" disabled={!!busy || (!body.trim() && !files.length)} onClick={() => void send()}>Comment</button>
        </div>
      </div>
    </div>
  );
}
