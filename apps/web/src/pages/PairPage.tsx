import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, errorKey } from '../lib/api';
import i18n from '../i18n';

/** do.foapps.com/pair: approve the doHub Windows app's sign-in code. The app opens this page with the code filled in. */
export default function PairPage() {
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get('code') ?? '');
  const [device, setDevice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { document.title = 'Sign in the Windows app · doHub'; }, []);
  useEffect(() => {
    setDevice(null); setError(null);
    if (code.replace(/[^A-Za-z0-9]/g, '').length !== 8) return;
    api.get<{ deviceName: string }>(`/pair?code=${encodeURIComponent(code)}`)
      .then((r) => setDevice(r.deviceName)).catch((e) => setError(i18n.t(errorKey(e))));
  }, [code]);

  const approve = async () => {
    setBusy(true); setError(null);
    try { setDone((await api.post<{ deviceName: string }>('/pair/approve', { code })).deviceName); } catch (e) { setError(i18n.t(errorKey(e))); } finally { setBusy(false); }
  };

  return (
    <main className="main settings">
      <header className="list-head"><h1>Sign in the Windows app</h1></header>
      <section className="card stack">
        {done ? (
          <>
            <p className="success">✓ {done} is signed in. You can go back to the app – it continues by itself.</p>
            <p className="muted small">You can sign it out again under <Link to="/settings">Settings</Link>.</p>
          </>
        ) : (
          <>
            <p>Check that the code below is the one the doHub app shows, then choose <strong>Sign in</strong>.</p>
            <input className="pair-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD-EFGH"
              maxLength={9} autoComplete="off" spellCheck={false} style={{ fontSize: 28, fontFamily: 'monospace', letterSpacing: 4, textAlign: 'center', maxWidth: 260 }} />
            {device && <p>Computer: <strong>{device}</strong></p>}
            <div><button className="btn" disabled={!device || busy} onClick={() => void approve()}>Sign in</button></div>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </section>
    </main>
  );
}
