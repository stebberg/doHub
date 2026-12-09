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
  doneAt: datetime('done_at', { mode: 'date' }),
  todoistId: varchar('todoist_id', { length: 40 }),
  createdAt: created(),
  updatedAt: datetime('updated_at', { mode: 'date' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (t) => [
  index('items_list').on(t.userId, t.categoryId, t.parentId, t.position),
  index('items_parent').on(t.parentId, t.position),
  index('items_due').on(t.userId, t.dueDate),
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
