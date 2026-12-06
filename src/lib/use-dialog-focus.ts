// Keyboard focus for modal dialogs: focus goes inside on opening, Tab and
// Shift+Tab stay inside, Escape closes, and focus goes back to what had it
// before (the opener) on closing. With dialogs stacked, only the one opened
// last reacts to the keyboard.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** The dialogs open now, the last one on top: only it handles keys. */
const stack: object[] = [];

/** What Tab can reach inside `root`, in document order (jsdom has no layout: hidden means the attributes). */
export function focusablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => {
    if (el.getAttribute('tabindex') === '-1') return false;
    if (el.matches(':disabled')) return false; // also inside a disabled <fieldset>
    const hidden = el.closest('[hidden], [aria-hidden="true"]');
    return !(hidden && root.contains(hidden));
  });
}

/**
 * For `order`: a group of radios is one Tab stop, like in the browser (the
 * checked one, else the first of the group); arrows move between them.
 */
export function oneStopPerRadioGroup(els: HTMLElement[]): HTMLElement[] {
  const radios = els.filter((el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'radio');
  return els.filter(el => {
    if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true;
    const group = radios.filter(r => r.name === el.name);
    return el === (group.find(r => r.checked) ?? group[0]);
  });
}

export interface DialogFocusOptions {
  /** Called on Escape (the latest one: no need to memoise it). */
  onClose: () => void;
  /** Selector of the element to focus on opening; else the first focusable, else the dialog. */
  initial?: string;
  /** Escape does nothing (e.g. while saving). */
  disabled?: boolean;
  /** Reorders (or narrows) the Tab stops, which come in document order. */
  order?: (els: HTMLElement[]) => HTMLElement[];
}

export function useDialogFocus(
  ref: RefObject<HTMLElement | null>,
  { onClose, initial, disabled, order }: DialogFocusOptions,
) {
  // Read during render: a child's autoFocus moves focus before any effect runs
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null));
  const latest = useRef({ onClose, initial, disabled, order });
  // What had the focus inside when the effect was last cleaned up: StrictMode
  // runs the effect twice, and the cleanup in between gives focus to the opener
  const focusedInside = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { latest.current = { onClose, initial, disabled, order }; });

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const token = {};
    stack.push(token);

    // Focus inside: the `initial` element, else what autoFocus chose (or had it
    // before a StrictMode re-run), else the first focusable, else the dialog
    const wanted = latest.current.initial ? dialog.querySelector<HTMLElement>(latest.current.initial) : null;
    const before = focusedInside.current;
    focusedInside.current = null;
    if (wanted) wanted.focus();
    else if (before && before.isConnected && dialog.contains(before) && !dialog.contains(document.activeElement)) before.focus();
    else if (!dialog.contains(document.activeElement)) {
      const first = focusablesIn(dialog)[0];
      if (first) first.focus();
      else {
        if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;
        dialog.focus();
      }
    }

    const tabStops = () => {
      const els = focusablesIn(dialog);
      return latest.current.order ? latest.current.order(els) : els;
    };

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== token) return;
      // A key in another modal opened over this one without the hook (the
      // command palette) is that modal's business
      const target = e.target instanceof Element ? e.target : null;
      if (target && !dialog.contains(target) && target.closest('[aria-modal="true"]')) return;
      if (e.key === 'Escape') {
        if (latest.current.disabled) return;
        // The page, or a dialog under this one, doesn't react too
        e.stopPropagation();
        latest.current.onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const stops = tabStops();
      const active = document.activeElement as HTMLElement | null;
      if (!stops.length) {
        e.preventDefault();
        if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;
        dialog.focus();
        return;
      }
      const first = stops[0], last = stops[stops.length - 1];
      if (!active || !dialog.contains(active)) {
        // Focus got out: bring it back in
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (latest.current.order) {
        // A custom order: move along it from any stop, not only at the ends
        // (the browser would follow document order between them)
        e.preventDefault();
        const i = stops.indexOf(active);
        const next = i < 0
          ? (e.shiftKey ? last : first)
          : stops[(i + (e.shiftKey ? stops.length - 1 : 1)) % stops.length];
        next.focus();
        return;
      }
      if (e.shiftKey && (active === first || active === dialog)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };

    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      const i = stack.lastIndexOf(token);
      if (i >= 0) stack.splice(i, 1);
      const active = document.activeElement as HTMLElement | null;
      focusedInside.current = active && dialog.contains(active) ? active : null;
      // Only when focus is still ours to give: inside this dialog, or lost to
      // the page (another modal opened over it, e.g. the palette, keeps it)
      const lost = !active || active === document.body || !active.isConnected;
      if (opener && opener.isConnected && (lost || dialog.contains(active))) opener.focus();
    };
  }, [ref, opener]);
}
