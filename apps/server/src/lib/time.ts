/** Local dates and times in a person's time zone (reminders, Todoist's UTC due times). */

export const DEFAULT_TZ = 'Europe/Stockholm';

export function isTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

/** { date: "2026-12-09", time: "14:30" } for a moment, as seen in `tz`. */
export function localParts(at: Date, tz: string): { date: string; time: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** The UTC moment of a local date and time in `tz` (DST-safe to the minute). */
export function toUtc(date: string, time: string, tz: string): Date {
  const guess = new Date(`${date}T${time}:00Z`);
  // Correct by the zone's offset at that moment (twice, for DST edges).
  let t = guess.getTime();
  for (let i = 0; i < 2; i++) {
    const seen = localParts(new Date(t), tz);
    const diff = new Date(`${seen.date}T${seen.time}:00Z`).getTime() - guess.getTime();
    t -= diff;
  }
  return new Date(t);
}
