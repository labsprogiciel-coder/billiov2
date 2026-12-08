// @vitest-environment jsdom
// Journaux, lot 4: figures with context, « À comptabiliser » first, a real « Comptabiliser »
// sent only after its 8 s « Annuler » line, « Écart … · Corriger », deferred delete.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntry } from '@/lib/accounting-data';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const e = (id: string, date: string, posted: boolean, d: number, c: number, piece: string, journal: string, label: string): JournalEntry =>
  ({ id, journal, date, piece, label, posted, lines: [{ acct: '601', d, c: 0 }, { acct: '401', d: 0, c }] });
const ENTRIES = [
  e('p1', '2026-12-04', true, 1_250_000, 1_250_000, 'BQ-0211', 'BQ', 'Encaissement SONABEL'),
  e('d1', '2026-12-05', false, 750_000, 750_000, 'VE-2026-0145', 'VE', 'Facture SOFITEX'),
  e('u1', '2026-11-28', false, 640_000, 615_000, 'BL-0457', 'AC', 'Achat ciment CIMAF'),
];
const J = (code: string, name: string) => ({ code, name, icon: 'x', color: 'var(--brand)' });
const hook = {
  postEntry: vi.fn<(id: string) => Promise<void>>(async () => {}),
  removeEntry: vi.fn<(id: string) => Promise<void>>(async () => {}),
  createEntry: vi.fn(async () => 'new'),
  moveDocuments: vi.fn<(from: string, to: string) => Promise<number>>(async () => 1),
};
const perms = { writable: true, postable: true };
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => perms }));
const badges = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('@/lib/use-menu-badges', () => ({ refreshMenuBadges: badges.refresh }));
vi.mock('@/lib/accounting-hooks', () => ({
  useJournalsData: () => ({
    data: { journals: { VE: J('VE', 'Ventes'), AC: J('AC', 'Achats'), BQ: J('BQ', 'Banque') }, accounts: [], entries: ENTRIES, opening: {}, periods: [], year: 2026 },
    loading: false, ...hook,
  }),
  useBalanceFns: () => ({ signedOf: () => 0 }),
}));
vi.mock('@/components/accounting/EntryComposer', () => ({
  default: (p: { initial?: JournalEntry; onCreate: (payload: unknown) => Promise<string> }) =>
    h('div', { 'data-composer': p.initial?.piece ?? 'new' },
      h('button', { type: 'button', onClick: () => { void p.onCreate({}).catch(() => {}); } }, 'Enregistrer le brouillon')),
}));

import JournalsPage from '@/pages/accounting/JournalsPage';

const N = ' ';
let host: HTMLDivElement;
let root: Root;
const confirmSpy = vi.fn(() => true);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 11, 7, 10));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  Object.values(hook).forEach(f => f.mockClear());
  hook.postEntry.mockImplementation(async () => {});
  hook.removeEntry.mockImplementation(async () => {});
  hook.moveDocuments.mockImplementation(async () => 1);
  badges.refresh.mockClear();
  window.confirm = confirmSpy;
  perms.postable = true;
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const render = async () => { await act(async () => root.render(h(MemoryRouter, null, h(JournalsPage)))); };
const $$ = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const rowOf = (text: string) => $$('tbody tr').find(r => r.textContent?.includes(text))!;
const groupOf = (text: string) => rowOf(text).closest('tbody')!.querySelector('.dt-group-label')!.textContent;
const button = (label: string, within: ParentNode = document) =>
  Array.from(within.querySelectorAll<HTMLButtonElement>('button')).find(b => b.getAttribute('aria-label')?.startsWith(label) || b.textContent?.trim() === label)!;
const click = async (b: HTMLElement) => { await act(async () => { b.click(); }); };

describe('JournalsPage', () => {
  it('shows the three figures with their grey line', async () => {
    await render();
    const cards = $$('.dt-strip > div').map(d => d.textContent);
    expect(cards[0]).toBe(`Brouillons2écritures1${N}390${N}000${N}F${N}CFA · plus ancien du 28/11 (9${N}j)`);
    expect(cards[1]).toContain('Mouvement total');
    expect(cards[1]).toContain('comptabilisé depuis le 01/01/2026');
    expect(cards[2]).toBe(`Contrôle1écartBL-0457 · 25${N}000${N}F`);
  });

  it('lists « À comptabiliser » first, the unbalanced draft on top, then « Comptabilisées »', async () => {
    await render();
    const labels = $$('.dt-group-label').map(x => x.textContent);
    expect(labels).toEqual(['À comptabiliser', 'Comptabilisées']);
    const rows = $$('tbody tr:not(.dt-group-head)').map(r => r.textContent ?? '');
    expect(rows[0]).toContain('BL-0457');
    expect(rows[1]).toContain('VE-2026-0145');
    expect(rows[2]).toContain('BQ-0211');
    expect(groupOf('BQ-0211')).toBe('Comptabilisées');
    expect(rowOf('VE-2026-0145').textContent).toContain('origine : facture');
    expect(rowOf('BL-0457').textContent).toContain('origine : facture fournisseur');
  });

  it('an unbalanced draft offers « Écart … · Corriger », which opens the composer on it', async () => {
    await render();
    const fix = button('Écart', rowOf('BL-0457'));
    expect(fix.textContent).toBe(`Écart 25${N}000${N}F · Corriger`);
    expect(button('Comptabiliser', rowOf('BL-0457'))).toBeUndefined();
    await click(fix);
    expect(document.querySelector('[data-composer]')?.getAttribute('data-composer')).toBe('BL-0457');
  });

  it('« Comptabiliser » shows the green line and posts only once its 8 s are over', async () => {
    await render();
    await click(button('Comptabiliser VE-2026-0145'));
    const line = document.querySelector('.jrn-confirm .confirm-line')!;
    expect(line.textContent).toContain('VE-2026-0145 comptabilisée');
    expect(line.textContent).toContain(`Rejoint «${N}Comptabilisées${N}» dans 8${N}s`);
    await act(async () => { vi.advanceTimersByTime(7_000); });
    expect(hook.postEntry).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1_100); });
    expect(hook.postEntry).toHaveBeenCalledWith('d1');
    expect(document.querySelector('.jrn-confirm')).toBeNull();
  });

  it('« Annuler » drops the post before it is sent', async () => {
    await render();
    await click(button('Comptabiliser VE-2026-0145'));
    await click(button('Annuler'));
    expect(document.querySelector('.jrn-confirm')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(hook.postEntry).not.toHaveBeenCalled();
  });

  it('deleting a draft from « ⋯ » is deferred too, without the browser’s box', async () => {
    await render();
    await click(button('Autres actions', rowOf('VE-2026-0145')));
    const items = $$('[role="menuitem"]');
    expect(items.map(i => i.textContent?.trim())).toEqual(['Modifier', 'Voir les lignes', 'Supprimer']);
    await click(items[2]);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(document.querySelector('.jrn-confirm')?.textContent).toContain('Brouillon VE-2026-0145 supprimé');
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(hook.removeEntry).toHaveBeenCalledWith('d1');
  });

  it('leaving the page sends what is still counting down', async () => {
    await render();
    await click(button('Comptabiliser VE-2026-0145'));
    act(() => root.unmount());
    expect(hook.postEntry).toHaveBeenCalledWith('d1');
    root = createRoot(host);
  });

  it('a post still goes on time when its row leaves the screen (search, journal chip)', async () => {
    await render();
    await click(button('Comptabiliser VE-2026-0145'));
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'BQ-0211');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelector('.jrn-confirm')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(hook.postEntry).toHaveBeenCalledTimes(1);
    expect(hook.postEntry).toHaveBeenCalledWith('d1');
  });

  it('hovering the green line holds the post', async () => {
    await render();
    await click(button('Comptabiliser VE-2026-0145'));
    const line = document.querySelector('.jrn-confirm .confirm-line')!;
    await act(async () => { line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(hook.postEntry).not.toHaveBeenCalled();
    await act(async () => { line.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(hook.postEntry).toHaveBeenCalledWith('d1');
  });

  it('a failed post says so, with « À comptabiliser » in French guillemets', async () => {
    hook.postEntry.mockImplementation(async () => { throw new Error('denied'); });
    await render();
    await click(button('Comptabiliser VE-2026-0145'));
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(document.querySelector('.jrn-failure')?.textContent).toContain(`Elle reste dans «${N}À comptabiliser${N}».`);
  });

  it('« Corriger » saves the new draft, moves the Coffre’s documents onto it, then deletes the old one', async () => {
    const order: string[] = [];
    hook.createEntry.mockImplementation(async () => { order.push('create'); return 'new'; });
    hook.moveDocuments.mockImplementation(async (from, to) => { order.push(`move ${from}>${to}`); return 1; });
    hook.removeEntry.mockImplementation(async id => { order.push(`remove ${id}`); });
    await render();
    await click(button('Écart', rowOf('BL-0457')));
    await click(button('Enregistrer le brouillon'));
    expect(order).toEqual(['create', 'move u1>new', 'remove u1']);
    expect(document.querySelector('.jrn-failure')).toBeNull();
    expect(badges.refresh).toHaveBeenCalled();
  });

  it('when the documents can’t follow, the old draft is kept and the page says why', async () => {
    hook.moveDocuments.mockImplementation(async () => { throw new Error('denied'); });
    await render();
    await click(button('Écart', rowOf('BL-0457')));
    await click(button('Enregistrer le brouillon'));
    expect(hook.removeEntry).not.toHaveBeenCalled();
    const msg = document.querySelector('.jrn-failure')?.textContent ?? '';
    expect(msg).toContain('les documents du Coffre rattachés à BL-0457 n’ont pas pu le suivre');
    expect(msg).toContain(`gardé dans «${N}À comptabiliser${N}»`);
  });

  it('when the old draft can’t be deleted after « Modifier », the page says so', async () => {
    hook.removeEntry.mockImplementation(async () => { throw new Error('denied'); });
    await render();
    await click(button('Autres actions', rowOf('VE-2026-0145')));
    await click($$('[role="menuitem"]')[0]);
    await click(button('Enregistrer le brouillon'));
    expect(hook.moveDocuments).toHaveBeenCalledWith('d1', 'new');
    expect(document.querySelector('.jrn-failure')?.textContent)
      .toContain(`l’ancien VE-2026-0145 n’a pas pu être retiré : supprimez-le dans «${N}À comptabiliser${N}».`);
  });

  it('the drawer’s « Supprimer le brouillon » is red, like every delete', async () => {
    await render();
    await click(button('Autres actions', rowOf('VE-2026-0145')));
    await click($$('[role="menuitem"]')[1]);
    expect(button('Supprimer le brouillon').classList.contains('btn-danger')).toBe(true);
  });

  it('a role that can’t post sees no « Comptabiliser »', async () => {
    perms.postable = false;
    await render();
    expect(button('Comptabiliser', rowOf('VE-2026-0145'))).toBeUndefined();
  });
});
