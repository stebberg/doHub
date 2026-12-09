import { useState } from 'react';
import { addDays, dueLabel, todayIso } from '../lib/data';
import { Modal, openDialog } from './Dialogs';

/** Resolves with a date (YYYY-MM-DD), null for "no date", or undefined when cancelled. */
export function pickDate(current: string | null): Promise<string | null | undefined> {
  return openDialog<{ date: string | null }>((done) => <DateBody current={current} done={done} />).then((r) => (r ? r.date : undefined));
}

function DateBody({ current, done }: { current: string | null; done: (v: { date: string | null } | null) => void }) {
  const [value, setValue] = useState(current ?? todayIso());
  const today = todayIso();
  // Next Monday (or a week from today if it is Monday).
  const dow = new Date().getDay();
  const nextWeek = addDays(today, ((8 - dow) % 7) || 7);
  const quick: [string, string][] = [['Today', today], ['Tomorrow', addDays(today, 1)], ['Next week', nextWeek], ['In a month', addDays(today, 30)]];
  return (
    <Modal title="Due date" onClose={() => done(null)}>
      <div className="date-quick">
        {quick.map(([label, d]) => (
          <button key={label} className={`btn secondary${current === d ? ' on' : ''}`} onClick={() => done({ date: d })}>
            {label}<span className="muted small">{dueLabel(d) === label ? '' : dueLabel(d)}</span>
          </button>
        ))}
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (value) done({ date: value }); }}>
        <input type="date" className="grow" value={value} onChange={(e) => setValue(e.target.value)} />
        <button className="btn" disabled={!value}>Set</button>
      </form>
      {current && <button className="btn secondary" onClick={() => done({ date: null })}>Remove due date</button>}
    </Modal>
  );
}
