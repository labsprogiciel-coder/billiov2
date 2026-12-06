// @vitest-environment jsdom
import { act, createElement as h, StrictMode, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusablesIn, useDialogFocus } from '@/lib/use-dialog-focus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Dialog({ onClose, disabled, initial }: { onClose: () => void; disabled?: boolean; initial?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, { onClose, disabled, initial });
  // Hidden and disabled controls at both ends: Tab must skip them
  return h('div', { ref, role: 'dialog', 'aria-modal': 'true' },
    h('button', { id: 'off0', type: 'button', disabled: true }, 'Inactif'),
    h('span', { 'aria-hidden': 'true' }, h('button', { id: 'aria0', type: 'button' }, 'Masqué')),
    h('button', { id: 'first', type: 'button' }, 'Fermer'),
    h('input', { id: 'field' }),
    h('button', { id: 'last', type: 'button' }, 'Valider'),
    h('button', { id: 'hidden', type: 'button', hidden: true }, 'Caché'),
    h('button', { id: 'off', type: 'button', disabled: true }, 'Inactif'),
    h('button', { id: 'neg', type: 'button', tabIndex: -1 }, 'Hors tab'),
  );
}

let host: HTMLDivElement;
let root: Root;
let opener: HTMLButtonElement;

beforeEach(() => {
  opener = document.createElement('button');
  opener.id = 'opener';
  document.body.appendChild(opener);
  opener.focus();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const render = (props: Parameters<typeof Dialog>[0]) => act(() => root.render(h(Dialog, props)));
const press = (key: string, shiftKey = false) => {
  const e = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
  act(() => { (document.activeElement ?? document.body).dispatchEvent(e); });
  return e;
};
const focused = () => document.activeElement?.id;

describe('useDialogFocus', () => {
  it('focuses the first focusable element on opening', () => {
    render({ onClose: () => {} });
    expect(focused()).toBe('first');
  });

  it('focuses the `initial` element when given', () => {
    render({ onClose: () => {}, initial: 'input' });
    expect(focused()).toBe('field');
  });

  it('only counts visible, enabled, tabbable controls', () => {
    render({ onClose: () => {} });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(focusablesIn(dialog).map(el => el.id)).toEqual(['first', 'field', 'last']);
  });

  it('Tab on the last element wraps to the first (skipping hidden and disabled ones)', () => {
    render({ onClose: () => {} });
    document.getElementById('last')!.focus();
    const e = press('Tab');
    expect(e.defaultPrevented).toBe(true);
    expect(focused()).toBe('first');
  });

  it('Shift+Tab on the first element wraps to the last', () => {
    render({ onClose: () => {} });
    expect(focused()).toBe('first');
    const e = press('Tab', true);
    expect(e.defaultPrevented).toBe(true);
    expect(focused()).toBe('last');
  });

  it('Tab in the middle is left to the browser', () => {
    render({ onClose: () => {}, initial: 'input' });
    const e = press('Tab');
    expect(e.defaultPrevented).toBe(false);
  });

  it('brings focus back inside when it got out', () => {
    render({ onClose: () => {} });
    opener.focus();
    press('Tab');
    expect(focused()).toBe('first');
  });

  it('Escape calls onClose and stops there', () => {
    const onClose = vi.fn();
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    render({ onClose });
    press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outer);
  });

  it('Escape does nothing while disabled', () => {
    const onClose = vi.fn();
    render({ onClose, disabled: true });
    press('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('uses the latest onClose', () => {
    const first = vi.fn(), second = vi.fn();
    render({ onClose: first });
    render({ onClose: second });
    press('Escape');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('gives focus back to the opener on closing', () => {
    render({ onClose: () => {} });
    expect(focused()).toBe('first');
    act(() => root.render(null));
    expect(focused()).toBe('opener');
  });

  it('keeps the autoFocus element under StrictMode', () => {
    function AutoDialog() {
      const ref = useRef<HTMLDivElement>(null);
      useDialogFocus(ref, { onClose: () => {} });
      return h('div', { ref, role: 'dialog', 'aria-modal': 'true' },
        h('button', { id: 'x', type: 'button' }, 'x'),
        h('input', { id: 'auto', autoFocus: true }),
      );
    }
    act(() => root.render(h(StrictMode, null, h(AutoDialog))));
    expect(focused()).toBe('auto');
  });

  it('leaves keys from another modal opened over it alone', () => {
    const onClose = vi.fn();
    render({ onClose });
    const palette = document.createElement('div');
    palette.setAttribute('aria-modal', 'true');
    const input = document.createElement('input');
    palette.appendChild(input);
    document.body.appendChild(palette);
    input.focus();
    press('Escape');
    const e = press('Tab');
    expect(onClose).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it('only the dialog opened last reacts to keys', () => {
    const below = vi.fn(), top = vi.fn();
    render({ onClose: below });
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const root2 = createRoot(host2);
    act(() => root2.render(h(Dialog, { onClose: top })));
    press('Escape');
    expect(top).toHaveBeenCalledTimes(1);
    expect(below).not.toHaveBeenCalled();
    act(() => root2.unmount());
    press('Escape');
    expect(below).toHaveBeenCalledTimes(1);
  });

  it('skips hidden inputs', () => {
    const div = document.createElement('div');
    div.innerHTML = '<input type="hidden" id="h"><button id="b">B</button>';
    expect(focusablesIn(div).map(el => el.id)).toEqual(['b']);
  });

  it('follows a custom order between middle stops too', () => {
    function Ordered() {
      const ref = useRef<HTMLDivElement>(null);
      // Reverse document order: c, b, a
      useDialogFocus(ref, { onClose: () => {}, order: els => [...els].reverse() });
      return h('div', { ref },
        h('button', { id: 'a', type: 'button' }, 'A'),
        h('button', { id: 'b', type: 'button' }, 'B'),
        h('button', { id: 'c', type: 'button' }, 'C'));
    }
    act(() => root.render(h(Ordered)));
    act(() => { document.getElementById('c')!.focus(); });
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(focused()).toBe('b');
    press('Tab');
    expect(focused()).toBe('a');
    press('Tab');
    expect(focused()).toBe('c');
    press('Tab', true);
    expect(focused()).toBe('a');
  });

  it('leaves focus in another modal opened over it when it closes', () => {
    render({ onClose: () => {} });
    const palette = document.createElement('div');
    palette.setAttribute('aria-modal', 'true');
    const input = document.createElement('input');
    palette.appendChild(input);
    document.body.appendChild(palette);
    input.focus();
    act(() => root.unmount());
    root = createRoot(host);
    expect(document.activeElement).toBe(input);
  });
});
