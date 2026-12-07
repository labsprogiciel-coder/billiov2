// @vitest-environment jsdom
// IconBar's « ⋯ » (board « Icônes d’action »): a row shows 3 buttons at most, the
// rest in a menu with the same coloured icons and full labels, Supprimer last after a
// divider; the menu opens and closes from the keyboard, and is placed so it never clips.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IconBar, { type IconAction } from '@/components/IconBar';

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const run = { acc: vi.fn(), dec: vi.fn(), rem: vi.fn(), inv: vi.fn(), pdf: vi.fn(), del: vi.fn() };
const sent = (): IconAction[] => [
  { key: 'acc', icon: 'check', label: 'Marquer accepté', forward: true, onClick: run.acc },
  { key: 'dec', icon: 'x', label: 'Marquer refusé', forward: true, onClick: run.dec },
  { key: 'rem', icon: 'bell', label: 'Relancer', onClick: run.rem },
  { key: 'inv', icon: 'arrow-right', label: 'Facturer', onClick: run.inv, disabled: true, hint: 'Patientez' },
  { key: 'pdf', icon: 'download', label: 'PDF', menuLabel: 'Télécharger le PDF', onClick: run.pdf },
  { key: 'del', icon: 'trash', label: 'Supprimer', danger: true, onClick: run.del },
];
const draw = (actions: IconAction[]) => act(() => root.render(h(IconBar, { label: 'Actions pour DEV-0116', actions })));
const more = () => host.querySelector<HTMLButtonElement>('[aria-label="Autres actions"]')!;
const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const key = (k: string) => act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });

describe('IconBar overflow', () => {
  it('shows the 2 forward actions and « ⋯ », nothing else', () => {
    draw(sent());
    const shown = [...host.querySelectorAll('.ib-bar > button, .ib-bar > .dt-menu-root > button')];
    expect(shown.map(b => b.getAttribute('aria-label'))).toEqual(['Marquer accepté', 'Marquer refusé', 'Autres actions']);
    expect(shown.map(b => b.className)).toEqual(['ib-btn tone-pay', 'ib-btn tone-danger', 'ib-btn tone-neutral more-btn']);
    expect(more().getAttribute('aria-haspopup')).toBe('menu');
    expect(more().getAttribute('aria-expanded')).toBe('false');
    // No separator: Supprimer is in the menu
    expect(host.querySelector('.ib-sep')).toBeNull();
  });

  it('lists the rest with coloured icons and full labels, Supprimer last after a divider', () => {
    draw(sent());
    act(() => more().click());
    expect(more().getAttribute('aria-expanded')).toBe('true');
    expect(items().map(b => b.textContent)).toEqual(['Relancer', 'FacturerPatientez', 'Télécharger le PDF', 'Supprimer']);
    expect(items().map(b => b.querySelector('.dt-mi-ico')!.className)).toEqual(
      ['dt-mi-ico tone-warn', 'dt-mi-ico tone-brand', 'dt-mi-ico tone-neutral', 'dt-mi-ico tone-danger'],
    );
    expect(items()[3].className).toBe('dt-mi danger dt-mi-sep');
    // An inactive item says why, and cannot be chosen
    expect(items()[1].disabled).toBe(true);
    expect(items()[1].getAttribute('aria-label')).toBe('Facturer · Patientez');
  });

  it('moves with the arrows, runs the chosen item and closes', () => {
    draw(sent());
    act(() => more().click());
    // The first item has focus; the inactive one is skipped
    expect(document.activeElement?.textContent).toBe('Relancer');
    key('ArrowDown');
    expect(document.activeElement?.textContent).toBe('Télécharger le PDF');
    key('ArrowDown');
    expect(document.activeElement?.textContent).toBe('Supprimer');
    key('ArrowDown');
    expect(document.activeElement?.textContent).toBe('Relancer');
    key('ArrowUp');
    expect(document.activeElement?.textContent).toBe('Supprimer');
    key('Home');
    expect(document.activeElement?.textContent).toBe('Relancer');
    act(() => (document.activeElement as HTMLButtonElement).click());
    expect(run.rem).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('closes on Escape, focus back on « ⋯ », and on a click outside', () => {
    draw(sent());
    act(() => more().click());
    key('Escape');
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(more());
    act(() => more().click());
    act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('opens above the button when the window has no room below, never past its edges', () => {
    draw(sent());
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(160);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
    vi.spyOn(more(), 'getBoundingClientRect').mockReturnValue({ top: 700, bottom: 726, left: 100, right: 126, width: 26, height: 26, x: 100, y: 700, toJSON: () => ({}) });
    Object.assign(window, { innerHeight: 768, innerWidth: 1024 });
    act(() => more().click());
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.style.position).toBe('fixed');
    expect(menu.style.top).toBe(`${700 - 4 - 160}px`);
    // Right edges aligned would start at -74 px: held at the margin
    expect(menu.style.left).toBe('8px');
  });

  it('keeps everything visible up to 3 actions, Supprimer after a separator', () => {
    draw([
      { icon: 'edit', label: 'Modifier', onClick: vi.fn() },
      { icon: 'download', label: 'PDF', onClick: vi.fn() },
      { icon: 'trash', label: 'Supprimer', danger: true, onClick: vi.fn() },
    ]);
    expect(more()).toBeNull();
    const bar = host.querySelector('.ib-bar')!;
    expect([...bar.children].map(e => e.getAttribute('aria-label') ?? e.className)).toEqual(['Modifier', 'PDF', 'ib-sep', 'Supprimer']);
  });
});
