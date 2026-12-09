import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type TouchEvent } from 'react';

export interface MenuItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
}

let current: { x: number; y: number; items: MenuItem[]; alignRight?: boolean } | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Opens the menu at (x, y); with alignRight, (x, y) is its top-right corner (e.g. under a ⋯ button). */
export function openMenu(x: number, y: number, items: MenuItem[], alignRight = false) {
  current = { x, y, alignRight, items: items.filter((i) => i.separator || i.label) };
  emit();
}
export function closeMenu() {
  if (current) { current = null; emit(); }
}

/** Props for an element that opens a menu on right-click, or on a long press (touch). */
export function menuHandlers(items: () => MenuItem[]) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number } | null = null;
  // After a long press the finger is lifted and the browser sends a click: that click must not also open/select.
  let pressed = false;
  return {
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      openMenu(e.clientX, e.clientY, items());
    },
    onTouchStart: (e: TouchEvent) => {
      // The innermost element with a menu wins (a folder row, not the tree around it).
      const native = e.nativeEvent as globalThis.TouchEvent & { menuClaimed?: boolean };
      if (native.menuClaimed) return;
      native.menuClaimed = true;
      const t = e.touches[0]!;
      start = { x: t.clientX, y: t.clientY };
      pressed = false;
      timer = setTimeout(() => {
        if (start) { pressed = true; navigator.vibrate?.(10); openMenu(start.x, start.y, items()); }
        timer = null;
      }, 550);
    },
    onTouchMove: (e: TouchEvent) => {
      const t = e.touches[0]!;
      if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10 && timer) { clearTimeout(timer); timer = null; }
    },
    onTouchEnd: (e: TouchEvent) => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (pressed) e.preventDefault(); // no click after a long press
    },
    onClickCapture: (e: MouseEvent) => {
      if (pressed) { pressed = false; e.preventDefault(); e.stopPropagation(); }
    },
  };
}

export function ContextMenuHost() {
  const menu = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => current);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(menu.alignRight ? menu.x - r.width : menu.x, window.innerWidth - r.width - 4)),
      y: Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4)),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) closeMenu(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    window.addEventListener('mousedown', close, true);
    window.addEventListener('touchstart', close, true);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('touchstart', close, true);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  if (!menu) return null;
  return (
    <>
    <div className="ctx-backdrop" aria-hidden="true" />
    <div ref={ref} className="ctx-menu" role="menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {menu.items.map((item, i) => item.separator
        ? <div key={i} className="ctx-sep" />
        : (
          <button key={i} role="menuitem" className={item.danger ? 'danger' : ''} disabled={item.disabled}
            onClick={() => { closeMenu(); item.onClick?.(); }}>
            {item.label}
          </button>
        ))}
    </div>
    </>
  );
}
