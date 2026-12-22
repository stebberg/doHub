import { useEffect, useState, type ReactNode } from 'react';
import type { Integrations, TodoistDirection } from '@dohub/shared';
import { api, errorKey, publicConfig } from '../lib/api';
import { changed, toast } from '../lib/data';
import { useSession } from '../lib/session';
import { confirmDialog } from '../components/Dialogs';
import i18n from '../i18n';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

function useIntegrations() {
  const [state, setState] = useState<Integrations | null>(null);
  const reload = () => api.get<Integrations>('/integrations').then(setState).catch(() => undefined);
  useEffect(() => { void reload(); }, []);
  // While a sync runs, look again shortly.
  useEffect(() => {
    if (!state?.todoist.syncing) return;
    const t = setTimeout(() => { void reload(); changed(); }, 2000);
    return () => clearTimeout(t);
  }, [state]);
  return { state, setState, reload };
}

/** Runs an action; shows its error under the form instead of a toast. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(i18n.t(errorKey(e))); return undefined; } finally { setBusy(false); }
  };
  return { busy, error, go };
}

const DIRECTIONS: { value: TodoistDirection; label: string; hint: string }[] = [
  { value: 'both', label: 'Both ways', hint: 'Changes in doHub and in Todoist reach the other side.' },
  { value: 'from', label: 'Only from Todoist', hint: 'Todoist → doHub. What you change in doHub stays in doHub.' },
  { value: 'to', label: 'Only to Todoist', hint: 'doHub → Todoist. What changes in Todoist doesn\'t come here.' },
];

function DirectionPicker({ value, onChange, disabled }: { value: TodoistDirection; onChange: (v: TodoistDirection) => void; disabled?: boolean }) {
  return (
    <fieldset className="directions" disabled={disabled}>
      <legend className="small muted">Sync direction</legend>
      {DIRECTIONS.map((d) => (
        <label key={d.value} className={`direction${value === d.value ? ' on' : ''}`}>
          <input type="radio" name="td-direction" value={d.value} checked={value === d.value} onChange={() => onChange(d.value)} />
          <span><strong>{d.label}</strong><span className="muted small">{d.hint}</span></span>
        </label>
      ))}
    </fieldset>
  );
}

function TodoistCard({ s, set }: { s: Integrations; set: (v: Integrations) => void }) {
  const [token, setToken] = useState('');
  const [direction, setDirection] = useState<TodoistDirection>(s.todoist.direction);
  const a = useAction();
  const td = s.todoist;
  const connected = td.status !== 'off';
  const status: Record<string, ReactNode> = {
    ok: <span className="success">Connected</span>,
    error: <span className="error">Connected, but the last sync failed</span>,
    token: <span className="error">Todoist refused the token – connect again with a new one</span>,
  };
  return (
    <section className="card stack">
      <h2>Todoist</h2>
      <p className="muted small">
        Sync with Todoist: projects are categories, sections are subcategories, tasks and subtasks are items, with due dates (and times),
        repeats, descriptions and comments. Changes arrive within a minute – right away while doHub is open – in the direction you choose.
        Custom fields, files on items, icons and colours stay in doHub.
      </p>
      {connected && td.status !== 'token' ? (
        <>
          <p>{status[td.status] ?? td.status}{td.direction !== 'both' && <span className="muted"> · {DIRECTIONS.find((d) => d.value === td.direction)?.label.toLowerCase()}</span>}{td.syncing && <span className="muted"> · syncing…</span>}</p>
          <p className="muted small">
            Last sync: {when(td.lastSyncAt)}{td.pending > 0 && ` · ${td.pending} change${td.pending === 1 ? '' : 's'} waiting to be sent`}
          </p>
          {td.lastError && <p className="error small">{td.lastError}</p>}
          <DirectionPicker value={td.direction} disabled={a.busy} onChange={async (v) => {
            const r = await a.go(() => api.patch<Integrations>('/integrations/todoist', { direction: v }));
            if (r) { set(r); window.dispatchEvent(new Event('dohub:integrations')); }
          }} />
          {td.direction !== 'both' && (
            <p className="muted small">Switching to both ways later catches up: changes made on the side that wasn't synced are sent then (deletions excepted).</p>
          )}
          <div className="row wrap">
            <button className="btn secondary" disabled={a.busy} onClick={() => void a.go(async () => {
              const r = await api.post<{ applied: number }>('/integrations/todoist/sync?force=1');
              if (r.applied) changed();
              set(await api.get<Integrations>('/integrations'));
              toast(r.applied ? `${r.applied} change${r.applied === 1 ? '' : 's'} from Todoist` : 'Up to date');
            })}>Sync now</button>
            <button className="btn danger" disabled={a.busy} onClick={async () => {
              if (!(await confirmDialog('Stop syncing with Todoist? Everything stays in doHub (and in Todoist); connecting again continues where it left off.'))) return;
              const r = await a.go(() => api.del<Integrations>('/integrations/todoist'));
              if (r) set(r);
            }}>Disconnect</button>
          </div>
        </>
      ) : (
        <>
          {td.status === 'token' && <p>{status.token}</p>}
          <p className="muted small">
            Paste your API token from Todoist → Settings → Integrations → Developer. It is stored encrypted and only used for the sync.{' '}
            {direction === 'both' && 'The first sync links what already matches (same names), brings in the rest and sends what is only in doHub to Todoist.'}
            {direction === 'from' && 'The first sync links what already matches (same names) and brings in the rest. Nothing is sent to Todoist.'}
            {direction === 'to' && 'The first sync links what already matches (same names) and sends what is only in doHub to Todoist. Nothing comes in.'}
          </p>
          <DirectionPicker value={direction} onChange={setDirection} />
          <form className="row wrap" onSubmit={async (e) => {
            e.preventDefault();
            const r = await a.go(() => api.post<Integrations>('/integrations/todoist', { token: token.trim(), direction }));
            if (r) { set(r); setToken(''); window.dispatchEvent(new Event('dohub:integrations')); }
          }}>
            <input className="grow" type="password" autoComplete="off" placeholder="Todoist API token" value={token} onChange={(e) => setToken(e.target.value)} />
            <button className="btn" disabled={a.busy || token.trim().length < 10}>{a.busy ? 'Connecting…' : 'Connect'}</button>
          </form>
        </>
      )}
      {a.error && <p className="error">{a.error}</p>}
    </section>
  );
}

function PushoverCard({ s, set }: { s: Integrations; set: (v: Integrations) => void }) {
  const [user, setUser] = useState('');
  const [token, setToken] = useState('');
  const [morning, setMorning] = useState(s.pushover.morning ?? '');
  const a = useAction();
  const po = s.pushover;
  const save = (patch: Record<string, unknown>) => a.go(async () => set(await api.patch<Integrations>('/integrations/notify', patch)));
  return (
    <section className="card stack">
      <h2>Notifications</h2>
      <p className="muted small">
        Sent to the foapps app on your iPhone (allow notifications there), and with Pushover if you set it up below.
        Times are in {s.timezone}.
      </p>
      <label className="row wrap">
        <input type="checkbox" checked={!!po.morning} onChange={(e) => { const v = e.target.checked ? morning || '07:30' : null; setMorning(v ?? ''); void save({ morning: v }); }} />
        <span>A summary of the day at</span>
        <input type="time" value={morning} disabled={!po.morning} onChange={(e) => setMorning(e.target.value)}
          onBlur={() => { if (po.morning && morning && morning !== po.morning) void save({ morning }); }} />
      </label>
      <label className="row wrap">
        <input type="checkbox" checked={po.due} onChange={(e) => void save({ due: e.target.checked })} />
        <span>A reminder when an item with a time is due,</span>
        <select value={po.before} disabled={!po.due} onChange={(e) => void save({ before: Number(e.target.value) })}>
          {[[0, 'at the time'], [5, '5 minutes before'], [10, '10 minutes before'], [15, '15 minutes before'], [30, '30 minutes before'], [60, '1 hour before']]
            .map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <h3>Pushover</h3>
      {po.configured ? (
        <>
          <p><span className="success">Pushover is set up.</span></p>
          <div className="row wrap">
            <button className="btn secondary" disabled={a.busy} onClick={() => void a.go(async () => { await api.post('/integrations/pushover/test'); toast('Sent – check your phone'); })}>Send a test</button>
            <button className="btn danger" disabled={a.busy} onClick={async () => { const r = await a.go(() => api.del<Integrations>('/integrations/pushover')); if (r) set(r); }}>Remove keys</button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">
            For notifications on a phone without the foapps app. On pushover.net, copy <strong>your user key</strong>, and
            create an application (name it doHub) to get its <strong>API token</strong>. Both are stored encrypted.
          </p>
          <form className="stack" onSubmit={async (e) => {
            e.preventDefault();
            const r = await a.go(() => api.put<Integrations>('/integrations/pushover', { user: user.trim(), token: token.trim() }));
            if (r) { set(r); setUser(''); setToken(''); }
          }}>
            <input placeholder="Your user key" autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} />
            <input type="password" placeholder="Application API token" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
            <div><button className="btn" disabled={a.busy || user.trim().length < 20 || token.trim().length < 20}>Save</button></div>
          </form>
        </>
      )}
      {a.error && <p className="error">{a.error}</p>}
    </section>
  );
}

interface DeviceView { id: string; name: string; createdAt: string; lastSeenAt: string | null; appVersion: string | null; current: boolean }

/** Computers signed in with the doHub Windows app (do.foapps.com/pair). */
function WindowsCard() {
  const [devices, setDevices] = useState<DeviceView[] | null>(null);
  const reload = () => api.get<{ devices: DeviceView[] }>('/devices').then((r) => setDevices(r.devices)).catch(() => undefined);
  useEffect(() => { void reload(); }, []);
  const signOut = async (d: DeviceView) => {
    if (!(await confirmDialog(`Sign out ${d.name}? The doHub app on that computer stops working until it is signed in again.`))) return;
    await api.del(`/devices/${d.id}`).catch(() => undefined);
    void reload();
  };
  return (
    <section className="card stack">
      <h2>Windows app</h2>
      <p className="muted small">
        doHub for Windows has all of doHub in its own window, and can bring in Jira tickets as items.
        Download it on <a href="https://foapps.com/dohub" target="_blank" rel="noreferrer">foapps.com/dohub</a> and
        sign in with the code it shows.
      </p>
      {devices && devices.length > 0 && (
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {devices.map((d) => (
            <li key={d.id} className="row wrap">
              <span className="grow"><strong>{d.name}</strong>{d.current && ' (this app)'}
                <span className="muted small"> · signed in {when(d.createdAt)} · last seen {when(d.lastSeenAt)}{d.appVersion ? ` · version ${d.appVersion}` : ''}</span>
              </span>
              <button className="btn secondary" onClick={() => void signOut(d)}>Sign out</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function SettingsPage() {
  const { me } = useSession();
  const [foapps, setFoapps] = useState('https://foapps.com');
  const { state, setState } = useIntegrations();
  useEffect(() => { document.title = 'Settings · doHub'; void publicConfig().then((c) => setFoapps(c.foappsUrl)); }, []);

  return (
    <main className="main settings">
      <header className="list-head"><h1>Settings</h1></header>

      <section className="card stack">
        <h2>Account</h2>
        <p>Signed in as <strong>{me?.nickname}</strong> ({me?.email}).</p>
        <p className="muted small">Name, email, password and passkeys belong to your foapps account.</p>
        <div><a className="btn secondary" href={`${foapps}/account`} target="_blank" rel="noreferrer">Manage account on foapps.com</a></div>
      </section>

      {state ? <TodoistCard s={state} set={setState} /> : <section className="card muted">…</section>}
      {state && <PushoverCard s={state} set={setState} />}
      <WindowsCard />
    </main>
  );
}
