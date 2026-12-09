import { useState } from 'react';
import { api } from '../lib/api';
import { addDays, dueLabel, run, todayIso } from '../lib/data';
import { Modal, openDialog } from './Dialogs';

export interface DueValue { dueDate: string | null; dueTime: string | null; recurrence?: null }

/** Resolves with the new due date and time (both null = none), or undefined when cancelled. */
export function pickDue(current: { dueDate: string | null; dueTime: string | null; recurrence: string | null }): Promise<DueValue | undefined> {
  return openDialog<DueValue>((done) => <DueBody current={current} done={done} />).then((r) => r ?? undefined);
}

/** Opens the picker for an item and saves what was chosen. */
export async function editDue(it: { id: number; dueDate: string | null; dueTime: string | null; recurrence: string | null }) {
  const v = await pickDue(it);
  if (v) await run(() => api.patch(`/items/${it.id}`, v));
}

function DueBody({ current, done }: {
  current: { dueDate: string | null; dueTime: string | null; recurrence: string | null };
  done: (v: DueValue | null) => void;
}) {
  const [date, setDate] = useState(current.dueDate ?? todayIso());
  const [time, setTime] = useState(current.dueTime ?? '');
  const today = todayIso();
  // Next Monday (or a week from today if it is Monday).
  const dow = new Date().getDay();
  const nextWeek = addDays(today, ((8 - dow) % 7) || 7);
  const quick: [string, string][] = [['Today', today], ['Tomorrow', addDays(today, 1)], ['Next week', nextWeek], ['In a month', addDays(today, 30)]];
  const pick = (d: string) => done({ dueDate: d, dueTime: time || null });
  return (
    <Modal title="Due date" onClose={() => done(null)}>
      <div className="date-quick">
        {quick.map(([label, d]) => (
          <button key={label} className={`btn secondary${current.dueDate === d ? ' on' : ''}`} onClick={() => pick(d)}>
            {label}<span className="muted small">{dueLabel(d) === label ? '' : dueLabel(d)}</span>
          </button>
        ))}
      </div>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (date) pick(date); }}>
        <div className="row">
          <input type="date" className="grow" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time (optional)" />
          {time && <button type="button" className="icon-btn small" title="No time" onClick={() => setTime('')}>×</button>}
        </div>
        <p className="muted small">The time is optional. With a time, a reminder can be sent to your phone (Settings → Notifications).</p>
        <div className="row end"><button className="btn" disabled={!date}>Set</button></div>
      </form>
      {current.recurrence && (
        <div className="row repeat-row">
          <span className="grow small">↻ Repeats <strong>{current.recurrence}</strong> – completing it moves it to the next date.</span>
          <button className="btn secondary small" onClick={() => done({ dueDate: current.dueDate, dueTime: current.dueTime, recurrence: null })}>Stop repeating</button>
        </div>
      )}
      {current.dueDate && <button className="btn secondary" onClick={() => done({ dueDate: null, dueTime: null })}>Remove due date</button>}
    </Modal>
  );
}
