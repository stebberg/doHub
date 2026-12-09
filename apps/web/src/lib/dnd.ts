import type { DragEvent } from 'react';

/** What is being dragged inside the app (HTML5 drag and drop; dataTransfer can't be read during dragover). */
export type DragItem = { kind: 'item'; id: number } | { kind: 'category'; id: number };

const MIME = 'application/x-dohub';
let current: DragItem | null = null;

export const dragging = () => current;

export function dragProps(item: DragItem, text?: string) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      current = item;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(MIME, JSON.stringify(item));
      if (text) e.dataTransfer.setData('text/plain', text);
      document.body.classList.add('is-dragging');
    },
    onDragEnd: () => {
      current = null;
      document.body.classList.remove('is-dragging');
    },
  };
}

/** Props for a drop zone. `accept` decides from the dragged item; `onDrop` gets it. */
export function dropProps(
  accept: (item: DragItem) => boolean,
  onDrop: (item: DragItem, e: DragEvent) => void,
  setOver?: (over: boolean) => void,
) {
  return {
    onDragOver: (e: DragEvent) => {
      if (!current || !accept(current)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setOver?.(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as Node).contains(e.relatedTarget as Node)) setOver?.(false);
    },
    onDrop: (e: DragEvent) => {
      setOver?.(false);
      const item = current;
      if (!item || !accept(item)) return;
      e.preventDefault();
      e.stopPropagation();
      current = null;
      document.body.classList.remove('is-dragging');
      onDrop(item, e);
    },
  };
}

/** Whether the pointer is in the upper half of the element (drop before) or lower half (drop after). */
export const upperHalf = (e: DragEvent) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientY < r.top + r.height / 2;
};
export const leftHalf = (e: DragEvent) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientX < r.left + r.width / 2;
};

/** Where on a row the pointer is: top quarter = before, bottom quarter = after, the middle = into it. */
export type Zone = 'before' | 'into' | 'after';
export const zoneOf = (e: DragEvent, allowInto = true): Zone => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const y = (e.clientY - r.top) / r.height;
  if (!allowInto) return y < 0.5 ? 'before' : 'after';
  return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'into';
};
