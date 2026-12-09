import { z } from 'zod';

/** Field types a category can give its items. */
export const fieldTypes = ['text', 'number', 'date', 'url', 'checkbox', 'select'] as const;
export type FieldType = (typeof fieldTypes)[number];

const id = z.number().int().positive();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ---- Input ----

export const updateMeSchema = z.object({
  expandedCategories: z.array(id).max(5000).optional(),
  /** IANA time zone of the browser, e.g. "Europe/Stockholm". */
  timezone: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/).max(64).optional(),
});

/** "HH:MM", 24 hours. */
export const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const categoryInput = z.object({
  name: z.string().trim().min(1).max(200),
  icon: z.string().max(32).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  parentId: id.nullable().optional(),
});
export const categoryPatch = categoryInput.partial().omit({ parentId: true });

/** Put a category (or item) under a parent, before a sibling (or last). */
export const moveCategorySchema = z.object({
  parentId: id.nullable(),
  beforeId: id.nullable().optional(),
});

export const fieldInput = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(fieldTypes).default('text'),
  options: z.array(z.string().trim().min(1).max(100)).max(100).nullable().optional(),
});
export const fieldPatch = fieldInput.partial();
export const orderSchema = z.object({ ids: z.array(id).max(5000) });

export const itemInput = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(200_000).nullable().optional(),
  /** null = Inbox. Ignored for a subitem (it takes its parent's category). */
  categoryId: id.nullable().optional(),
  parentId: id.nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  dueTime: timeOfDay.nullable().optional(),
  /** Put it first instead of last. */
  first: z.boolean().optional(),
});
export const itemPatch = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().max(200_000).nullable().optional(),
  dueDate: isoDate.nullable().optional(),
  /** Needs a due date; null = all day. */
  dueTime: timeOfDay.nullable().optional(),
  /** Repeats come from Todoist; here they can only be removed. */
  recurrence: z.null().optional(),
  /** Custom field values by field id; an empty string or null removes a value. */
  values: z.record(z.string().regex(/^\d+$/), z.string().max(10_000).nullable()).optional(),
});

/** Move an item: into a category (or the Inbox with null), or under another item. */
export const moveItemSchema = z.union([
  z.object({ categoryId: id.nullable(), beforeId: id.nullable().optional() }),
  z.object({ parentId: id, beforeId: id.nullable().optional() }),
  /** Make a subitem a top item of its category again. */
  z.object({ toTop: z.literal(true), beforeId: id.nullable().optional() }),
]);
export const completeSchema = z.object({ all: z.boolean().optional() });

export const commentInput = z.object({ body: z.string().max(100_000) });


// ---- Output ----

export interface PublicConfig { foappsUrl: string; maxUploadBytes: number }

export interface Me {
  id: number;
  email: string;
  nickname: string;
  locale: string;
  expandedCategories: number[];
  timezone: string | null;
}

export interface Category {
  id: number;
  parentId: number | null;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
  /** Open items in this category (all levels, not its subcategories). */
  openCount: number;
}

export interface Field {
  id: number;
  categoryId: number;
  name: string;
  type: FieldType;
  options: string[] | null;
  position: number;
}

export interface FileInfo {
  id: number;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  hasThumb: boolean;
  isImage: boolean;
  createdAt: string;
}

/** An item as it shows in a list. */
export interface ItemRow {
  id: number;
  categoryId: number | null;
  parentId: number | null;
  title: string;
  hasDescription: boolean;
  position: number;
  dueDate: string | null;
  dueTime: string | null;
  recurrence: string | null;
  done: boolean;
  doneAt: string | null;
  subOpen: number;
  subTotal: number;
  commentCount: number;
  fileCount: number;
}

export interface Comment {
  id: number;
  body: string;
  createdAt: string;
  updatedAt: string;
  files: FileInfo[];
}

/** A custom field shown on an item, with its value (if any). */
export interface ItemField extends Field {
  value: string | null;
  /** The field belongs to a category the item is no longer in (the value is kept). */
  foreign: boolean;
  categoryName: string;
}

export interface ItemDetail extends ItemRow {
  description: string | null;
  createdAt: string;
  updatedAt: string;
  /** Top item first, direct parent last. */
  ancestors: { id: number; title: string; done: boolean }[];
  children: ItemRow[];
  fields: ItemField[];
  files: FileInfo[];
  comments: Comment[];
}

/** An item in a dated or searched list, with where it lives. */
export interface ItemHit extends ItemRow {
  path: string;
}

export interface TreeNode {
  id: number;
  parentId: number | null;
  title: string;
  done: boolean;
  position: number;
}


// ---- Integrations ----

/** both: two-way; from: only Todoist → doHub; to: only doHub → Todoist. */
export const TODOIST_DIRECTIONS = ['both', 'from', 'to'] as const;
export type TodoistDirection = (typeof TODOIST_DIRECTIONS)[number];
export const todoistConnectSchema = z.object({ token: z.string().trim().min(10).max(200), direction: z.enum(TODOIST_DIRECTIONS).optional() });
export const todoistSettingsSchema = z.object({ direction: z.enum(TODOIST_DIRECTIONS) });
export const pushoverSchema = z.object({
  user: z.string().trim().regex(/^[A-Za-z0-9]{20,40}$/),
  token: z.string().trim().regex(/^[A-Za-z0-9]{20,40}$/),
});
export const notifySchema = z.object({
  /** Daily summary at this local time, or null for none. */
  morning: timeOfDay.nullable().optional(),
  /** Notify when an item with a time is due. */
  due: z.boolean().optional(),
  /** Minutes before the due time. */
  before: z.number().int().min(0).max(1440).optional(),
});

export interface Integrations {
  timezone: string;
  todoist: {
    /** off | ok | error | token */
    status: string;
    direction: TodoistDirection;
    lastSyncAt: string | null;
    lastError: string | null;
    /** Changes here not yet in Todoist. */
    pending: number;
    syncing: boolean;
  };
  pushover: { configured: boolean; morning: string | null; due: boolean; before: number };
}
