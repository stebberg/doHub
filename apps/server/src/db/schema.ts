import {
  mysqlTable, int, varchar, text, mediumtext, boolean, datetime, date, mysqlEnum, primaryKey, index, uniqueIndex,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

const created = () => datetime('created_at', { mode: 'date' }).notNull().default(sql`CURRENT_TIMESTAMP`);

/** This app's user for a foapps account (name, email and login live on foapps.com). */
export const users = mysqlTable('users', {
  id: int('id').autoincrement().primaryKey(),
  accountId: int('account_id').notNull(),
  email: varchar('email', { length: 190 }).notNull(),
  nickname: varchar('nickname', { length: 30 }).notNull(),
  locale: varchar('locale', { length: 10 }).notNull().default('en'),
  blocked: boolean('blocked').notNull().default(false),
  /** Category ids open in the sidebar tree (JSON array). */
  expandedCategories: text('expanded_categories'),
  /** IANA zone from the browser, for reminders at the right local time. */
  timezone: varchar('timezone', { length: 64 }),
  // Todoist two-way sync. The token is encrypted (lib/secrets.ts).
  tdToken: text('td_token'),
  tdSyncToken: text('td_sync_token'),
  tdInboxId: varchar('td_inbox_id', { length: 40 }),
  /** off | ok | error | token (Todoist refused the token). */
  tdStatus: varchar('td_status', { length: 20 }).notNull().default('off'),
  /** both | from (Todoist → doHub only) | to (doHub → Todoist only). */
  tdDirection: varchar('td_direction', { length: 4 }).notNull().default('both'),
  tdLastSyncAt: datetime('td_last_sync_at', { mode: 'date' }),
  tdLastError: varchar('td_last_error', { length: 500 }),
  /** One sync at a time per person, across server processes. */
  tdLockUntil: datetime('td_lock_until', { mode: 'date' }),
  // Pushover notifications (both keys encrypted).
  poUser: text('po_user'),
  poToken: text('po_token'),
  /** "07:30": a summary of the day at that time; null = none. */
  notifyMorning: varchar('notify_morning', { length: 5 }),
  /** A notification when an item with a time is due. */
  notifyDue: boolean('notify_due').notNull().default(true),
  notifyBefore: int('notify_before').notNull().default(0),
  lastSummaryOn: date('last_summary_on', { mode: 'string' }),
  createdAt: created(),
}, (t) => [uniqueIndex('users_account').on(t.accountId)]);

/** A tree of categories per user. Items without a category are in the Inbox. */
export const categories = mysqlTable('categories', {
  id: int('id').autoincrement().primaryKey(),
  userId: int('user_id').notNull(),
  parentId: int('parent_id'),
  name: varchar('name', { length: 200 }).notNull(),
  /** An emoji. */
  icon: varchar('icon', { length: 32 }),
  color: varchar('color', { length: 16 }),
  position: int('position').notNull().default(0),
  todoistId: varchar('todoist_id', { length: 40 }),
  /** Todoist sync: >0 = changed here since the last push; td_state = what Todoist had at the last sync (JSON). */
  tdDirty: int('td_dirty').notNull().default(0),
  tdState: text('td_state'),
  createdAt: created(),
}, (t) => [index('categories_user').on(t.userId, t.parentId, t.position)]);

export const FIELD_TYPES = ['text', 'number', 'date', 'url', 'checkbox', 'select'] as const;

/** Custom fields of a category; items in the category and its subcategories get them. */
export const categoryFields = mysqlTable('category_fields', {
  id: int('id').autoincrement().primaryKey(),
  categoryId: int('category_id').notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  type: mysqlEnum('type', FIELD_TYPES).notNull().default('text'),
  /** Choices for a select field (JSON array of strings). */
  options: text('options'),
  position: int('position').notNull().default(0),
}, (t) => [index('fields_category').on(t.categoryId, t.position)]);

/** A to-do. Subitems are items with a parent; they share the category of their top item. */
export const items = mysqlTable('items', {
  id: int('id').autoincrement().primaryKey(),
  userId: int('user_id').notNull(),
  categoryId: int('category_id'),
  parentId: int('parent_id'),
  title: varchar('title', { length: 500 }).notNull(),
  /** Markdown. */
  description: mediumtext('description'),
  position: int('position').notNull().default(0),
  dueDate: date('due_date', { mode: 'string' }),
  /** "14:30" local time, or null for all day. */
  dueTime: varchar('due_time', { length: 5 }),
  /** Todoist's repeat text ("every monday"); completing moves the date instead. */
  recurrence: varchar('recurrence', { length: 200 }),
  /** The due moment a reminder was sent for ("2026-12-09T14:30"). */
  remindedFor: varchar('reminded_for', { length: 20 }),
  doneAt: datetime('done_at', { mode: 'date' }),
  todoistId: varchar('todoist_id', { length: 40 }),
  /** Todoist sync: >0 = changed here since the last push; td_state = what Todoist had at the last sync (JSON). */
  tdDirty: int('td_dirty').notNull().default(0),
  tdState: text('td_state'),
  createdAt: created(),
  updatedAt: datetime('updated_at', { mode: 'date' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (t) => [
  index('items_list').on(t.userId, t.categoryId, t.parentId, t.position),
  index('items_parent').on(t.parentId, t.position),
  index('items_due').on(t.userId, t.dueDate),
  index('items_dirty').on(t.userId, t.tdDirty),
  index('items_todoist').on(t.userId, t.todoistId),
]);

/** Custom field values. They stay with the item when it moves to another category. */
export const itemValues = mysqlTable('item_values', {
  itemId: int('item_id').notNull(),
  fieldId: int('field_id').notNull(),
  value: text('value').notNull(),
}, (t) => [primaryKey({ columns: [t.itemId, t.fieldId] }), index('values_field').on(t.fieldId)]);

export const comments = mysqlTable('comments', {
  id: int('id').autoincrement().primaryKey(),
  itemId: int('item_id').notNull(),
  userId: int('user_id').notNull(),
  /** Markdown. */
  body: mediumtext('body').notNull(),
  todoistId: varchar('todoist_id', { length: 40 }),
  /** Todoist sync: >0 = changed here since the last push; td_state = what Todoist had at the last sync (JSON). */
  tdDirty: int('td_dirty').notNull().default(0),
  tdState: text('td_state'),
  createdAt: created(),
  updatedAt: datetime('updated_at', { mode: 'date' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (t) => [index('comments_item').on(t.itemId, t.createdAt)]);

/** Files on an item or on a comment, stored under DATA_DIR/files/<user id>/<key>. */
export const files = mysqlTable('files', {
  id: int('id').autoincrement().primaryKey(),
  userId: int('user_id').notNull(),
  itemId: int('item_id'),
  commentId: int('comment_id'),
  name: varchar('name', { length: 255 }).notNull(),
  mime: varchar('mime', { length: 120 }).notNull(),
  size: int('size').notNull(),
  width: int('width'),
  height: int('height'),
  /** A small JPEG made by the browser when an image was uploaded. */
  hasThumb: boolean('has_thumb').notNull().default(false),
  storageKey: varchar('storage_key', { length: 64 }).notNull(),
  createdAt: created(),
}, (t) => [index('files_item').on(t.itemId), index('files_comment').on(t.commentId)]);

/** Things deleted here that still have to be deleted in Todoist. */
export const tdDeletes = mysqlTable('td_deletes', {
  id: int('id').autoincrement().primaryKey(),
  userId: int('user_id').notNull(),
  /** item | project | section | note */
  kind: varchar('kind', { length: 10 }).notNull(),
  todoistId: varchar('todoist_id', { length: 48 }).notNull(),
  createdAt: created(),
}, (t) => [index('td_deletes_user').on(t.userId)]);

/** A computer signed in with the doHub Windows app (it sends `Authorization: Bearer dod_…`; only the hash is kept). */
export const devices = mysqlTable('devices', {
  id: varchar('id', { length: 24 }).primaryKey(),
  userId: int('user_id').notNull(),
  name: varchar('name', { length: 80 }).notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  appVersion: varchar('app_version', { length: 40 }),
  lastSeenAt: datetime('last_seen_at', { mode: 'date' }),
  createdAt: created(),
}, (t) => [uniqueIndex('devices_token').on(t.tokenHash), index('devices_user').on(t.userId)]);

/** A sign-in the app has started: it shows the code, the person approves it on do.foapps.com/pair. */
export const pairings = mysqlTable('pairings', {
  /** sha256 of the pairing id only the app knows. */
  id: varchar('id', { length: 64 }).primaryKey(),
  codeHash: varchar('code_hash', { length: 64 }).notNull(),
  deviceName: varchar('device_name', { length: 80 }).notNull(),
  /** Set when approved; the token is made when the app picks it up. */
  userId: int('user_id'),
  expiresAt: datetime('expires_at', { mode: 'date' }).notNull(),
}, (t) => [index('pairings_code').on(t.codeHash)]);

/** Things brought in from elsewhere (a Jira ticket from the Windows app): each key only once, even after the item is gone. */
export const imports = mysqlTable('imports', {
  userId: int('user_id').notNull(),
  sourceKey: varchar('source_key', { length: 190 }).notNull(),
  itemId: int('item_id'),
  createdAt: created(),
}, (t) => [primaryKey({ columns: [t.userId, t.sourceKey] })]);
