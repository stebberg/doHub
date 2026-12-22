import { and, asc, eq, gte, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { items, users } from '../db/schema.js';
import { config } from '../config.js';
import { unseal } from './secrets.js';
import { sendPushover, type PushoverMessage } from './pushover.js';
import { notifyApp, type AppNotification } from './foappsPush.js';
import { DEFAULT_TZ, localParts, toUtc } from './time.js';
import type { Fetch } from './todoist.js';

type User = typeof users.$inferSelect;

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Runs every minute (cron): the morning summary once a day, and a reminder when an item with a time is due
 * (or `notify_before` minutes earlier). Reminders older than two hours are skipped, so a pause never floods the phone.
 * Sent with Pushover (when set up) and to the foapps iPhone app (when the person has it).
 */
export async function notifyUser(db: Db, user: User, fetcher: Fetch, now: Date): Promise<number> {
  const token = unseal(user.poToken);
  const key = unseal(user.poUser);
  const app = !!config.hubSecret;
  if ((!token || !key) && !app) return 0;
  const send = async (m: PushoverMessage, n: AppNotification) => {
    const [po, phone] = await Promise.all([
      token && key ? sendPushover(fetcher, token, key, m).then((r) => r.ok) : false,
      app ? notifyApp({ foappsUrl: config.foappsUrl, hubSecret: config.hubSecret, hub: 'do', fetcher }, user.accountId, n) : false,
    ]);
    return po || phone;
  };
  const tz = user.timezone ?? DEFAULT_TZ;
  const { date: today, time } = localParts(now, tz);
  let sent = 0;

  if (user.notifyMorning && user.lastSummaryOn !== today) {
    const since = minutes(time) - minutes(user.notifyMorning);
    if (since >= 0 && since < 180) {
      // Marked first: a failed send is not repeated every minute.
      await db.update(users).set({ lastSummaryOn: today }).where(eq(users.id, user.id));
      const due = await db.select().from(items)
        .where(and(eq(items.userId, user.id), isNull(items.doneAt), isNotNull(items.dueDate), lte(items.dueDate, today)))
        .orderBy(asc(items.dueDate), asc(items.dueTime), asc(items.position));
      if (due.length) {
        const overdue = due.filter((i) => i.dueDate! < today).length;
        const lines = due.slice(0, 12).map((i) => `• ${i.dueDate! < today ? '⚠️ ' : ''}${i.dueTime ? `${i.dueTime} ` : ''}${i.title}`);
        if (due.length > 12) lines.push(`… and ${due.length - 12} more`);
        const title = `Today: ${due.length} item${due.length === 1 ? '' : 's'}${overdue ? ` (${overdue} overdue)` : ''}`;
        const message = lines.join('\n');
        if (await send({ title, message, url: `${config.appUrl}/today`, urlTitle: 'Open Today' },
          { title, body: message, path: '/today', collapseId: 'morning' })) sent++;
      }
    }
  }

  if (user.notifyDue) {
    const soon = await db.select().from(items).where(and(eq(items.userId, user.id), isNull(items.doneAt), isNotNull(items.dueTime),
      gte(items.dueDate, addDays(today, -1)), lte(items.dueDate, addDays(today, 2))));
    for (const it of soon) {
      const when = `${it.dueDate}T${it.dueTime}`;
      if (it.remindedFor === when) continue;
      const fireAt = toUtc(it.dueDate!, it.dueTime!, tz).getTime() - user.notifyBefore * 60_000;
      const late = now.getTime() - fireAt;
      if (late < 0 || late > 2 * 3600_000) continue;
      await db.update(items).set({ remindedFor: when }).where(eq(items.id, it.id));
      const message = `Due ${it.dueDate === today ? 'today' : it.dueDate} at ${it.dueTime}${it.recurrence ? ` · ${it.recurrence}` : ''}`;
      if (await send({ title: it.title, message, url: `${config.appUrl}/i/${it.id}` },
        { title: it.title, body: message, path: `/i/${it.id}`, collapseId: `item-${it.id}` })) sent++;
    }
  }
  return sent;
}
