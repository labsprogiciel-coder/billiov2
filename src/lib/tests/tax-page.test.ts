// @vitest-environment jsdom
// Fiscalité, lot 4: « À déclarer » under the figures, with the computation and « J-n »;
// « Marquer déclarée » shows the green line, then the deadline moves to « Déjà déclarées ».
// The marks are the organisation's (table tax_declarations; the API is faked here).
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntry } from '@/lib/accounting-data';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const e = (id: string, journal: string, date: string, lines: [string, number, number][]): JournalEntry =>
  ({ id, journal, date, piece: `${journal}-${id}`, label: id, posted: true, lines: lines.map(([acct, d, c]) => ({ acct, d, c })) });
const ENTRIES = [
  e('1', 'VE', '2026-11-04', [['411', 13_766_667, 0], ['701', 0, 11_666_667], ['443', 0, 2_100_000]]),
  e('2', 'AC', '2026-11-10', [['601', 4_750_000, 0], ['445', 855_000, 0], ['401', 0, 5_605_000]]),
];
const app = { orgId: 'org-tax', orgSettings: { taxRegime: 'RNI', businessCreationDate: '2020-01-01' }, showToast: vi.fn() };
const perms = { postable: true };
const db = vi.hoisted(() => {
  const rows = new Map<string, Record<string, { on: string; amount: number; label?: string }>>();
  return {
    rows,
    fetch: vi.fn(async (orgId: string) => {
      const out: Record<string, { on: string; amount: number }> = {};
      for (const [k, v] of Object.entries(rows.get(orgId) ?? {})) out[k] = { on: v.on, amount: v.amount };
      return out;
    }),
    mark: vi.fn(async (orgId: string, m: { key: string; declaredOn: string; amount: number; label?: string }) => {
      const marks = rows.get(orgId) ?? {};
      if (!marks[m.key]) rows.set(orgId, { ...marks, [m.key]: { on: m.declaredOn, amount: m.amount, label: m.label } });
    }),
    unmark: vi.fn(async (orgId: string, key: string) => {
      const { [key]: _gone, ...rest } = rows.get(orgId) ?? {};
      void _gone;
      rows.set(orgId, rest);
    }),
  };
});
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => perms }));
vi.mock('@/lib/api/tax-declarations', () => ({
  fetchTaxDeclarations: db.fetch, markTaxDeclared: db.mark, unmarkTaxDeclared: db.unmark,
}));
vi.mock('@/lib/accounting-hooks', () => ({
  useTaxData: () => ({ data: { journals: {}, entries: ENTRIES }, loading: false }),
}));

import TaxPage from '@/pages/accounting/TaxPage';
import { legacyStorageKey } from '@/lib/tax-declarations';

/** What the table holds for an organisation (without the labels). */
const marksOf = (orgId: string) => Object.fromEntries(Object.entries(db.rows.get(orgId) ?? {}).map(([k, v]) => [k, { on: v.on, amount: v.amount }]));
const markInTable = (orgId: string, key: string, on: string, amount: number) => db.rows.set(orgId, { ...(db.rows.get(orgId) ?? {}), [key]: { on, amount } });

const N = ' ';
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 11, 7, 10));
  localStorage.clear();
  db.rows.clear();
  db.fetch.mockClear();
  db.mark.mockClear();
  db.unmark.mockClear();
  perms.postable = true;
  app.showToast.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  app.orgId = 'org-tax';
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const render = async () => { await act(async () => root.render(h(MemoryRouter, null, h(TaxPage)))); };
const $$ = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const rowOf = (text: string) => $$('.tax-deadlines tbody tr').find(r => r.textContent?.includes(text));
const groupOf = (text: string) => rowOf(text)?.closest('tbody')?.querySelector('.dt-group-label')?.textContent;
const click = async (b: HTMLElement) => { await act(async () => { b.click(); }); };
const groupButton = (start: string) => $$('.tax-deadlines .dt-group-btn').find(b => b.textContent?.startsWith(start))!;
const markButton = (label: string) => rowOf(label)!.querySelector<HTMLButtonElement>('button[aria-label^="Marquer déclarée"]')!;

describe('TaxPage', () => {
  it('keeps the figures and puts the deadlines table right under them', async () => {
    await render();
    const strip = document.querySelector('.tax-deadlines')!.previousElementSibling!;
    expect(strip.textContent).toContain('TVA collectée');
    expect(document.body.textContent).toContain('TVA par mois');
    expect(document.body.textContent).toContain('IS / IBICA');
  });

  it('« À déclarer »: late first, then due within 45 days, each with its computation, J-n and amount', async () => {
    await render();
    expect($$('.tax-deadlines .dt-group-label').map(x => x.textContent)[0]).toBe('À déclarer');
    const row = rowOf('TVA CA3 — novembre 2026')!;
    expect(groupOf('TVA CA3 — novembre 2026')).toBe('À déclarer');
    expect(row.textContent).toContain(`collectée 2${N}100${N}000 − déductible 855${N}000`);
    expect(row.querySelector('.tax-due')!.textContent).toBe('15/12 · J-8');
    expect(row.querySelector('.tax-due')!.className).toContain('pending');
    expect(row.querySelector(".tax-num")!.textContent).toMatch(/^1\s245\s000$/);
    // Late ones come before
    const rows = $$('.tax-deadlines tbody tr:not(.dt-group-head)');
    const first = rows[0].querySelector('.tax-due')!;
    expect(first.className).toContain('overdue');
    expect(rows.indexOf(row)).toBeGreaterThan(0);
  });

  it('the others are folded', async () => {
    await render();
    const folded = $$('.tax-deadlines .dt-group-btn');
    expect(folded[0].textContent).toMatch(/^\d+ autres? échéances? à venir.*repliées?$/);
    expect(folded[0].getAttribute('aria-expanded')).toBe('false');
    expect(rowOf('IS / IBICA — Déclaration annuelle 2026')).toBeUndefined();
  });

  it('« Marquer déclarée » shows the green line, then the deadline is kept declared', async () => {
    await render();
    const row = rowOf('TVA CA3 — novembre 2026')!;
    await click(row.querySelector<HTMLButtonElement>('button[aria-label^="Marquer déclarée"]')!);
    const line = document.querySelector('.tax-confirm .confirm-line')!;
    expect(line.textContent).toContain(`TVA CA3 — novembre 2026 déclarée le 07/12 · 1${N}245${N}000${N}F${N}CFA`);
    expect(line.textContent).toContain(`Passe dans «${N}Déjà déclarées${N}» dans 8${N}s`);
    expect(marksOf('org-tax')).toEqual({});
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(marksOf('org-tax')).toEqual({ 'tva-2026-11': { on: '2026-12-07', amount: 1_245_000 } });
    expect(rowOf('TVA CA3 — novembre 2026')).toBeUndefined();
    const declared = $$('.tax-deadlines .dt-group-btn').find(b => b.textContent?.startsWith('Déjà déclarées'))!;
    expect(declared.textContent).toContain(`1${N}déclaration`);
  });

  it('the figures follow the shared band: change against last month, a « sur quoi » line, no pill without history', async () => {
    await render();
    const cards = $$('.dt-strip > div');
    const card = (label: string) => cards.find(c => c.querySelector('dt')?.textContent === label)!;
    const collected = card('TVA collectée (443)');
    // 1st–7 December against 1st–7 November: the sale of 04/11 is all there is
    expect(collected.querySelector('.dt-strip-delta')!.textContent).toBe(`\u2212100${N}% vs nov.`);
    expect(collected.querySelector('.dt-strip-note')!.textContent).toBe(`1${N}écriture · exercice 2026`);
    // The purchase of 10/11 is after the 7th: nothing to compare with
    expect(card('TVA déductible (445)').querySelector('.dt-strip-delta')).toBeNull();
    expect(card('IS estimé (27,5 %)').querySelector('.dt-strip-delta')).toBeNull();
    // Red only for what fell due recently; older unmarked deadlines are counted apart, not red
    const late = card('Échéances en retard');
    expect(late.querySelector('.dt-strip-note')!.className).toContain('late');
    expect(late.querySelector('.dt-strip-note')!.textContent).toMatch(/anciennes non marquées$/);
    expect(document.querySelector('.kpi-strip')).toBeNull();
  });

  it('« Remettre à déclarer » is deferred the same way, then the deadline is back to declare', async () => {
    markInTable('org-tax', 'tva-2026-10', '2026-11-14', 980_000);
    await render();
    await click(groupButton('Déjà déclarées'));
    const row = rowOf('TVA CA3 — octobre 2026')!;
    expect(row.textContent).toContain('déclarée le 14/11');
    await click(row.querySelector<HTMLButtonElement>('button[aria-label="Remettre à déclarer"]')!);
    const line = document.querySelector('.tax-confirm .confirm-line')!;
    expect(line.textContent).toContain('TVA CA3 — octobre 2026 remise à déclarer');
    expect(line.textContent).toContain(`Revient dans «${N}À déclarer${N}» dans 8${N}s`);
    expect(marksOf('org-tax')).toHaveProperty('tva-2026-10');
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(marksOf('org-tax')).toEqual({});
    expect(groupOf('TVA CA3 — octobre 2026')).toBe('À déclarer');
  });

  it('a mark is kept on time even when its group is folded away meanwhile', async () => {
    await render();
    await click(groupButton(''));
    const label = 'IS / IBICA — Déclaration annuelle 2026';
    await click(markButton(label));
    expect(document.querySelector('.tax-confirm')).not.toBeNull();
    // fold « … autres échéances à venir » again: the line leaves the screen
    await click($$('.tax-deadlines .dt-group-btn').find(b => b.getAttribute('aria-expanded') === 'true')!);
    expect(document.querySelector('.tax-confirm')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(marksOf('org-tax')).toHaveProperty('is-2026');
  });

  it('leaving the page keeps the mark that was counting down', async () => {
    await render();
    await click(markButton('TVA CA3 — novembre 2026'));
    act(() => root.unmount());
    expect(marksOf('org-tax')).toEqual({ 'tva-2026-11': { on: '2026-12-07', amount: 1_245_000 } });
    root = createRoot(host);
  });

  it('switching organisation keeps the mark under the organisation it was made in', async () => {
    await render();
    await click(markButton('TVA CA3 — novembre 2026'));
    app.orgId = 'org-other';
    await render();
    expect(marksOf('org-tax')).toHaveProperty('tva-2026-11');
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(marksOf('org-other')).toEqual({});
    expect(document.querySelector('.tax-confirm')).toBeNull();
  });

  it('a mark refused after the page was left says so in the app’s toast', async () => {
    db.mark.mockImplementationOnce(async () => { throw new Error('Failed to fetch'); });
    await render();
    await click(markButton('TVA CA3 — novembre 2026'));
    act(() => root.unmount());
    await act(async () => { await Promise.resolve(); });
    expect(marksOf('org-tax')).toEqual({});
    expect(app.showToast).toHaveBeenCalledWith('TVA CA3 — novembre 2026 n’a pas pu être marquée déclarée : connexion impossible, réessayez.', true);
    root = createRoot(host);
  });

  it('a mark refused after switching organisation says so in the toast, not on the other organisation’s page', async () => {
    db.mark.mockImplementationOnce(async () => { throw { code: '42501', message: 'new row violates row-level security policy' }; });
    await render();
    await click(markButton('TVA CA3 — novembre 2026'));
    app.orgId = 'org-other';
    await render();
    await act(async () => { await Promise.resolve(); });
    expect(marksOf('org-tax')).toEqual({});
    expect(app.showToast).toHaveBeenCalledWith('TVA CA3 — novembre 2026 n’a pas pu être marquée déclarée : votre rôle ne permet pas de marquer les déclarations.', true);
    expect(document.querySelector('.tax-failure')).toBeNull();
  });

  it('« Annuler » keeps it to declare', async () => {
    await render();
    await click(rowOf('TVA CA3 — novembre 2026')!.querySelector<HTMLButtonElement>('button[aria-label^="Marquer déclarée"]')!);
    await click(document.querySelector<HTMLButtonElement>('.tax-confirm .confirm-undo')!);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(marksOf('org-tax')).toEqual({});
    expect(groupOf('TVA CA3 — novembre 2026')).toBe('À déclarer');
    // Nothing was sent
    expect(db.mark).not.toHaveBeenCalled();
  });

  it('nothing is sent before the 8 s are over; then the mark goes with its label', async () => {
    await render();
    await click(markButton('TVA CA3 — novembre 2026'));
    await act(async () => { vi.advanceTimersByTime(7_000); });
    expect(db.mark).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1_100); });
    expect(db.mark).toHaveBeenCalledWith('org-tax', { key: 'tva-2026-11', declaredOn: '2026-12-07', amount: 1_245_000, label: 'TVA CA3 — novembre 2026' });
  });

  it('the marks of another user or device show (they come from the table)', async () => {
    markInTable('org-tax', 'tva-2026-11', '2026-12-05', 1_245_000);
    await render();
    expect(db.fetch).toHaveBeenCalledWith('org-tax');
    expect(rowOf('TVA CA3 — novembre 2026')).toBeUndefined();
    await click(groupButton('Déjà déclarées'));
    expect(rowOf('TVA CA3 — novembre 2026')!.textContent).toContain('déclarée le 05/12');
  });

  it('a mark the database refuses comes back to declare, with the reason above the table', async () => {
    db.mark.mockImplementationOnce(async () => { throw { code: '42501', message: 'new row violates row-level security policy' }; });
    await render();
    await click(markButton('TVA CA3 — novembre 2026'));
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(groupOf('TVA CA3 — novembre 2026')).toBe('À déclarer');
    const alert = document.querySelector('.tax-deadlines .tax-failure[role="alert"]')!;
    expect(alert.textContent).toContain('TVA CA3 — novembre 2026 n’a pas pu être marquée déclarée : votre rôle ne permet pas de marquer les déclarations.');
    await click(alert.querySelector<HTMLButtonElement>('button')!);
    expect(document.querySelector('.tax-failure')).toBeNull();
  });

  it('« Remettre à déclarer » refused: the mark stays as it was', async () => {
    markInTable('org-tax', 'tva-2026-10', '2026-11-14', 980_000);
    db.unmark.mockImplementationOnce(async () => { throw new Error('Failed to fetch'); });
    await render();
    await click(groupButton('Déjà déclarées'));
    await click(rowOf('TVA CA3 — octobre 2026')!.querySelector<HTMLButtonElement>('button[aria-label="Remettre à déclarer"]')!);
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(rowOf('TVA CA3 — octobre 2026')!.textContent).toContain('déclarée le 14/11');
    expect(document.querySelector('.tax-failure')!.textContent).toContain('n’a pas pu être remise à déclarer : connexion impossible, réessayez.');
  });

  it('marks that can’t be read: said in place, the table shows without them, « Réessayer » reads again', async () => {
    db.fetch.mockImplementationOnce(async () => { throw new Error('offline'); });
    markInTable('org-tax', 'tva-2026-11', '2026-12-05', 1_245_000);
    await render();
    const alert = document.querySelector('.tax-deadlines .tax-failure[role="alert"]')!;
    expect(alert.textContent).toContain('Les déclarations déjà marquées n’ont pas pu être lues');
    expect(groupOf('TVA CA3 — novembre 2026')).toBe('À déclarer');
    await click(alert.querySelector<HTMLButtonElement>('button')!);
    expect(document.querySelector('.tax-failure')).toBeNull();
    expect(rowOf('TVA CA3 — novembre 2026')).toBeUndefined();
  });

  it('read-only roles see the marks but neither « Marquer déclarée » nor « Remettre à déclarer »', async () => {
    perms.postable = false;
    markInTable('org-tax', 'tva-2026-10', '2026-11-14', 980_000);
    await render();
    expect(rowOf('TVA CA3 — novembre 2026')).toBeDefined();
    expect(document.querySelector('button[aria-label^="Marquer déclarée"]')).toBeNull();
    await click(groupButton('Déjà déclarées'));
    expect(rowOf('TVA CA3 — octobre 2026')!.textContent).toContain('déclarée le 14/11');
    expect(document.querySelector('button[aria-label="Remettre à déclarer"]')).toBeNull();
  });

  it('the marks this browser kept before the table move there once, for a role that posts', async () => {
    localStorage.setItem(legacyStorageKey('org-tax'), JSON.stringify({ 'tva-2026-10': { on: '2026-11-14', amount: 980_000 } }));
    perms.postable = false;
    await render();
    expect(db.mark).not.toHaveBeenCalled();
    expect(localStorage.getItem(legacyStorageKey('org-tax'))).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    perms.postable = true;
    await render();
    expect(marksOf('org-tax')).toEqual({ 'tva-2026-10': { on: '2026-11-14', amount: 980_000 } });
    expect(localStorage.getItem(legacyStorageKey('org-tax'))).toBeNull();
    await click(groupButton('Déjà déclarées'));
    expect(rowOf('TVA CA3 — octobre 2026')!.textContent).toContain('déclarée le 14/11');
  });
});
