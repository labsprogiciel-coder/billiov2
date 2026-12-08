// @vitest-environment jsdom
// The top bar, lot 4: pills on « Facturation » (late invoices, red) and « Comptabilité »
// (what waits, orange; red once a tax return is late), and each page's hint in the menus.
// A read that fails hides only its part.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const app = vi.hoisted(() => ({
  orgId: 'org-nav', loading: false, hasFeature: () => true,
  orgSettings: { taxRegime: 'RNI' },
  invoices: [] as { id: string; status: string; amount: number; due: string }[],
  payments: [] as unknown[],
  quotes: [] as { id: string; status: string; valid: string }[],
  userLabel: 'Awa', userInitials: 'AW', plan: 'business', isPlatformAdmin: false,
}));
const api = vi.hoisted(() => ({
  drafts: vi.fn<(orgId: string) => Promise<number>>(async () => 3),
  periods: vi.fn(async (...[, y]: [string, number]) => [{ id: 'p', orgId: 'o', year: y, month: 12, status: 'open', closedAt: null }]),
  docs: vi.fn(async () => [
    { source: 'vault', readStatus: 'to_check', check: ['amount'], linked: true },
    { source: 'vault', readStatus: 'read', check: [], linked: false },
    { source: 'kyb', readStatus: 'read', check: [], linked: false },
  ]),
  // The organisation's « Marquer déclarée » marks (table tax_declarations)
  marks: vi.fn<(orgId: string) => Promise<Record<string, { on: string; amount: number }>>>(async () => ({})),
  mark: vi.fn(async () => {}),
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => ({ postable: true, managesOrg: false }) }));
vi.mock('@/lib/use-modules', () => ({ useModules: () => ({ accounting: true }) }));
vi.mock('@/lib/api/accounting', () => ({ countDraftEntries: api.drafts, fetchFiscalPeriods: api.periods }));
vi.mock('@/lib/api/documents', () => ({ fetchDocuments: api.docs }));
vi.mock('@/lib/api/tax-declarations', () => ({ fetchTaxDeclarations: api.marks, markTaxDeclared: api.mark, unmarkTaxDeclared: vi.fn() }));
vi.mock('@/lib/vault', () => ({
  fieldsToCheck: (d: { check: string[] }) => d.check,
  isUnlinked: (d: { linked: boolean }) => !d.linked,
}));
vi.mock('@/components/CommandBox', () => ({ default: () => null }));
vi.mock('@/components/UpgradeModal', () => ({ default: () => null }));

import TopNav from '@/components/TopNav';
import { MENU_REFRESH_EVENT } from '@/lib/use-menu-badges';
import { legacyStorageKey, TAX_DECLARED_EVENT } from '@/lib/tax-declarations';

const N = ' ';
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Early January: nothing of last year is late yet, December VAT is due on the 15th
  vi.setSystemTime(new Date(2026, 0, 5, 10));
  localStorage.clear();
  app.invoices = [];
  app.quotes = [];
  app.orgId = 'org-nav';
  api.drafts.mockClear();
  api.drafts.mockImplementation(async () => 3);
  api.marks.mockReset();
  api.marks.mockImplementation(async () => ({}));
  api.mark.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const render = async () => {
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/dashboard'] }, h(TopNav, { onLogout: () => {} }))));
  await act(async () => { await Promise.resolve(); });
};
const area = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('.tn-area')).find(a => a.querySelector('.tn-link')?.textContent?.startsWith(label))!;
const openMenu = async (label: string) => {
  await act(async () => { area(label).querySelector<HTMLButtonElement>('.tn-toggle')!.click(); });
};
const hintOf = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('.tn-mi'))
  .find(m => m.querySelector('.tn-mi-label')?.textContent?.startsWith(label))!.querySelector('.tn-mi-hint')!;

describe('TopNav badges', () => {
  it('« Comptabilité » counts what waits, in orange, and each page says what waits there', async () => {
    await render();
    const pill = area('Comptabilité').querySelector('.tn-count')!;
    // 3 drafts + VAT and IUTS of December (15/01) and January (15/02) + 1 to check + 1 unlinked + December to close
    expect(pill.textContent).toBe('10');
    expect(pill.className).toBe('tn-count wait');
    expect(pill.getAttribute('aria-label')).toBe(`10${N}éléments en attente`);
    expect(api.periods).toHaveBeenCalledWith('org-nav', 2025);

    await openMenu('Comptabilité');
    expect(hintOf('Journaux').textContent).toBe(`3${N}brouillons à comptabiliser`);
    expect(hintOf('Journaux').className).toBe('tn-mi-hint wait');
    expect(hintOf('Fiscalité').textContent).toBe('TVA décembre à déclarer · J-10 · +3');
    expect(hintOf('Coffre').textContent).toBe(`1${N}à vérifier · 1${N}non rattaché`);
    expect(hintOf('Clôture').textContent).toBe('décembre à clôturer');
    // Nothing waits there: the usual line
    expect(hintOf('Plan comptable').textContent).toBe('Comptes SYSCOHADA');
    expect(hintOf('Plan comptable').className).toBe('tn-mi-hint');
  });

  it('red once a tax return is late', async () => {
    vi.setSystemTime(new Date(2026, 0, 20, 10));
    await render();
    expect(area('Comptabilité').querySelector('.tn-count')!.className).toBe('tn-count');
    await openMenu('Comptabilité');
    expect(hintOf('Fiscalité').className).toBe('tn-mi-hint late');
  });

  it('a count that can’t be read hides its part only', async () => {
    api.drafts.mockImplementation(async () => { throw new Error('offline'); });
    await render();
    expect(area('Comptabilité').querySelector('.tn-count')!.textContent).toBe('7');
    await openMenu('Comptabilité');
    expect(hintOf('Journaux').textContent).toBe('Écritures VT, AC, BQ, CA, OD');
  });

  it('« Facturation »: red pill with the late invoices, hints for Factures and Devis', async () => {
    app.invoices = [
      { id: 'F1', status: 'overdue', amount: 1_500_000, due: '2025-12-01' },
      { id: 'F2', status: 'overdue', amount: 850_000, due: '2025-12-10' },
      { id: 'F3', status: 'pending', amount: 100, due: '2026-02-01' },
    ];
    app.quotes = [{ id: 'D1', status: 'sent', valid: '2026-01-30' }];
    await render();
    const pill = area('Facturation').querySelector('.tn-count')!;
    expect(pill.textContent).toBe('2');
    expect(pill.className).toBe('tn-count');
    await openMenu('Facturation');
    expect(hintOf('Factures').textContent).toBe(`2${N}en retard · 2${N}350${N}000${N}F${N}CFA`);
    expect(hintOf('Factures').className).toBe('tn-mi-hint late');
    expect(hintOf('Devis').textContent).toBe(`1${N}sans réponse`);
  });

  it('reads the counts again when a page says something moved', async () => {
    await render();
    expect(api.drafts).toHaveBeenCalledTimes(1);
    api.drafts.mockImplementation(async () => 2);
    await act(async () => { window.dispatchEvent(new Event(MENU_REFRESH_EVENT)); });
    await act(async () => { await Promise.resolve(); });
    expect(api.drafts).toHaveBeenCalledTimes(2);
    expect(area('Comptabilité').querySelector('.tn-count')!.textContent).toBe('9');
  });

  it('a deadline marked declared (by anyone in the organisation) no longer waits', async () => {
    api.marks.mockImplementation(async () => ({ 'tva-2025-12': { on: '2026-01-04', amount: 0 } }));
    await render();
    expect(api.marks).toHaveBeenCalledWith('org-nav');
    expect(area('Comptabilité').querySelector('.tn-count')!.textContent).toBe('9');
    await openMenu('Comptabilité');
    expect(hintOf('Fiscalité').textContent).toBe('IUTS décembre à déclarer · J-10 · +2');
  });

  it('follows a mark at once (TAX_DECLARED_EVENT)', async () => {
    await render();
    expect(area('Comptabilité').querySelector('.tn-count')!.textContent).toBe('10');
    api.marks.mockImplementation(async () => ({ 'tva-2025-12': { on: '2026-01-05', amount: 0 } }));
    await act(async () => { window.dispatchEvent(new CustomEvent(TAX_DECLARED_EVENT, { detail: { orgId: 'org-nav' } })); });
    await act(async () => { await Promise.resolve(); });
    expect(area('Comptabilité').querySelector('.tn-count')!.textContent).toBe('9');
  });

  it('after switching organisation, the previous one’s marks are not counted while the new ones are read', async () => {
    api.marks.mockImplementation(async () => ({ 'tva-2025-12': { on: '2026-01-04', amount: 0 } }));
    await render();
    await openMenu('Comptabilité');
    expect(hintOf('Fiscalité').textContent).toBe('IUTS décembre à déclarer · J-10 · +2');
    // The new organisation's marks are still on their way
    let land: (m: Record<string, { on: string; amount: number }>) => void = () => {};
    api.marks.mockImplementation(() => new Promise(r => { land = r; }));
    app.orgId = 'org-nav-2';
    await render();
    expect(hintOf('Fiscalité').textContent).not.toContain('déclarer');
    await act(async () => { land({}); });
    await act(async () => { await Promise.resolve(); });
    expect(hintOf('Fiscalité').textContent).toBe('TVA décembre à déclarer · J-10 · +3');
    app.orgId = 'org-nav';
  });

  it('marks that can’t be read hide the tax part only', async () => {
    api.marks.mockImplementation(async () => { throw new Error('offline'); });
    await render();
    // 3 drafts + 1 to check + 1 unlinked + December to close; no deadline counted as if undeclared
    expect(area('Comptabilité').querySelector('.tn-count')!.textContent).toBe('6');
    await openMenu('Comptabilité');
    expect(hintOf('Journaux').textContent).toBe(`3${N}brouillons à comptabiliser`);
    expect(hintOf('Fiscalité').textContent).not.toContain('déclarer');
  });

  it('moves this browser’s old marks to the table (a role that posts)', async () => {
    localStorage.setItem(legacyStorageKey('org-nav'), JSON.stringify({ 'tva-2025-12': { on: '2026-01-04', amount: 0 } }));
    // The table keeps what is sent
    const table: Record<string, { on: string; amount: number }> = {};
    api.marks.mockImplementation(async () => ({ ...table }));
    api.mark.mockImplementation((async (_org: string, m: { key: string; declaredOn: string; amount: number }) => {
      table[m.key] = { on: m.declaredOn, amount: m.amount };
    }) as never);
    await render();
    await act(async () => { await Promise.resolve(); });
    expect(api.mark).toHaveBeenCalledWith('org-nav', { key: 'tva-2025-12', declaredOn: '2026-01-04', amount: 0 });
    expect(localStorage.getItem(legacyStorageKey('org-nav'))).toBeNull();
    expect(area('Comptabilité').querySelector('.tn-count')!.textContent).toBe('9');
  });
});
