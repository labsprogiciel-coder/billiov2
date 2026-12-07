// « ⋯ » button with a short menu of less common actions. Arrows move,
// Escape closes and gives focus back to the button. Each icon takes the colour
// of its action family (src/lib/icon-tone.ts); the risky items (Supprimer) come
// last, in red, after a divider. The menu is placed against the window, below
// the button or above it when there is no room, so a table or a panel never
// clips it.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import Icon from '@/components/Icon';
import { iconTone, type IconTone } from '@/lib/icon-tone';

export interface MoreMenuItem {
  label: string;
  icon?: string;
  /** Colour of the icon; by default the family of `icon`. */
  tone?: IconTone;
  danger?: boolean;
  disabled?: boolean;
  /** Why the item is inactive, shown next to its label. */
  hint?: string;
  run: () => void;
}

const FIXED: CSSProperties = { position: 'fixed', top: 0, left: 0, right: 'auto' };
const GAP = 4;
const MARGIN = 8;

export default function MoreMenu({ label, items, className = 'btn', tip }: {
  label: string;
  items: MoreMenuItem[];
  className?: string;
  /** Tooltip on the button, as on the icon buttons next to it (.ib-tip). */
  tip?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Below the button, right edges aligned; above it when the window has no room below
  // (written on the node before paint, so it never shows at the wrong spot)
  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current?.getBoundingClientRect();
    const menu = menuRef.current;
    if (!btn || !menu) return;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const below = btn.bottom + GAP;
    const top = below + h > vh - MARGIN && btn.top - GAP - h >= MARGIN ? btn.top - GAP - h : below;
    const left = Math.min(Math.max(MARGIN, btn.right - w), Math.max(MARGIN, vw - MARGIN - w));
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    const away = (e: Event) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    // A fixed menu would float away from its button: scrolling or resizing closes it
    const close = (e: Event) => { if (!(e.target instanceof Node) || !menuRef.current?.contains(e.target)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
      const list = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
      if (!list.length) return;
      e.preventDefault();
      const i = list.indexOf(document.activeElement as HTMLElement);
      const next = e.key === 'Home' ? 0
        : e.key === 'End' ? list.length - 1
          : e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      list[next].focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('focusin', away);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('focusin', away);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  if (!items.length) return null;
  // Supprimer and the like last, after a divider
  const safe = items.filter(it => !it.danger);
  const risky = items.filter(it => it.danger);
  const item = (it: MoreMenuItem, divider: boolean) => {
    const tone = it.tone ?? (it.danger ? 'danger' : it.icon ? iconTone(it.icon) : 'neutral');
    return (
      <button
        key={it.label} type="button" role="menuitem" disabled={it.disabled}
        className={`dt-mi${it.danger ? ' danger' : ''}${divider ? ' dt-mi-sep' : ''}`}
        aria-label={it.disabled && it.hint ? `${it.label} · ${it.hint}` : undefined}
        onClick={() => { setOpen(false); it.run(); }}
      >
        {it.icon && <span className={`dt-mi-ico tone-${tone}`} aria-hidden="true"><Icon name={it.icon} size={15} ariaHidden /></span>}
        {it.label}
        {it.disabled && it.hint && <span className="dt-mi-hint" aria-hidden="true">{it.hint}</span>}
      </button>
    );
  };
  return (
    <div className="dt-menu-root" ref={rootRef}>
      <button ref={btnRef} type="button" className={`${className} more-btn`} aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen(o => !o)}>
        <Icon name="dots" size={16} ariaHidden />
        {tip && <span className="ib-tip" aria-hidden="true">{tip}</span>}
      </button>
      {open && (
        <div
          ref={menuRef} className="dt-menu" role="menu" aria-label={label} style={FIXED}
          // A click between two items stays in the menu (a table row would open otherwise)
          onClick={e => e.stopPropagation()}
        >
          {safe.map(it => item(it, false))}
          {risky.map((it, i) => item(it, i === 0 && safe.length > 0))}
        </div>
      )}
    </div>
  );
}
