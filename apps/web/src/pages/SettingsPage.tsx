import { useEffect, useState } from 'react';
import type { TodoistImportResult } from '@dohub/shared';
import { api, errorKey, publicConfig } from '../lib/api';
import { changed } from '../lib/data';
import { useSession } from '../lib/session';
import i18n from '../i18n';

export default function SettingsPage() {
  const { me } = useSession();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TodoistImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [foapps, setFoapps] = useState('https://foapps.com');
  useEffect(() => { document.title = 'Settings · doHub'; void publicConfig().then((c) => setFoapps(c.foappsUrl)); }, []);

  const runImport = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      setResult(await api.post<TodoistImportResult>('/import/todoist', { token }));
      setToken('');
      changed();
    } catch (e) {
      setError(i18n.t(errorKey(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="main settings">
      <header className="list-head"><h1>Settings</h1></header>

      <section className="card stack">
        <h2>Account</h2>
        <p>Signed in as <strong>{me?.nickname}</strong> ({me?.email}).</p>
        <p className="muted small">Name, email, password and passkeys belong to your foapps account.</p>
        <div><a className="btn secondary" href={`${foapps}/account`} target="_blank" rel="noreferrer">Manage account on foapps.com</a></div>
      </section>

      <section className="card stack">
        <h2>Import from Todoist</h2>
        <p className="muted small">
          Brings your Todoist projects (as categories), sections (as subcategories), tasks and subtasks, due dates,
          descriptions and comments with their files into doHub. Done tasks aren't included. Running it again only adds what is new.
        </p>
        <p className="muted small">
          Your API token is in Todoist under Settings → Integrations → Developer. It is only used for this import and isn't stored.
        </p>
        <form className="row wrap" onSubmit={(e) => { e.preventDefault(); if (token.trim()) void runImport(); }}>
          <input className="grow" type="password" autoComplete="off" placeholder="Todoist API token" value={token} onChange={(e) => setToken(e.target.value)} />
          <button className="btn" disabled={busy || token.trim().length < 10}>{busy ? 'Importing…' : 'Import'}</button>
        </form>
        {error && <p className="error">{error}</p>}
        {result && (
          <p className="success">
            Imported {result.categories} categories, {result.items} items, {result.comments} comments and {result.files} files.
            {result.skippedFiles > 0 && ` ${result.skippedFiles} files could not be fetched.`}
          </p>
        )}
      </section>
    </main>
  );
}
