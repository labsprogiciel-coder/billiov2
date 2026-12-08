// @vitest-environment jsdom
// The invoice page's actions without toasts nor « Êtes-vous sûr ? » windows (board « Commun »):
// « Supprimer la facture » puts the draft in the trash and goes back to the list, where its row
// shows the green line; « Dupliquer » shows « Brouillon créé » with « Annuler » on the copy;
// « Émettre » shows a green line without « Annuler » (a legal number can't be taken back).
import { act, createElement as h, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoice } from '@/lib/schemas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const s = vi.hoisted(() => ({
  invoices: [] as Invoice[],
  showToast: vi.fn(),
  trash: vi.fn(),
  update: vi.fn(),
  save: vi.fn(),
  entry: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('@/lib/template-fonts', () => ({}));
vi.mock('@/lib/render-pdf', () => ({ renderInvoicePdf: vi.fn() }));
vi.mock('@/lib/api/branding', () => ({ documentImages: vi.fn() }));
vi.mock('@/lib/use-branding', () => ({ useOrgBranding: () => ({ logo: null }) }));
vi.mock('@/lib/api/payment-links', () => ({ paymentUrlForInvoice: vi.fn() }));
vi.mock('@/lib/api/activities', () => ({ createActivity: vi.fn() }));
vi.mock('@/lib/api/line-items', () => ({ fetchLineItems: () => Promise.resolve([{ id: 'l1', desc: 'Conseil', qty: 1, price: 1000 }]) }));
vi.mock('@/lib/api/credit-notes', () => ({ fetchCreditNotes: () => Promise.resolve([]) }));
vi.mock('@/lib/api/accounting', () => ({ recordInvoiceIssuanceEntry: s.entry }));
vi.mock('@/lib/api/invoice-drafts', () => ({ saveInvoiceDraft: s.save }));
vi.mock('@/lib/api/invoices', () => ({ trashInvoiceDraft: s.trash, updateInvoice: s.update, claimOriginal: vi.fn() }));
vi.mock('@/lib/use-payment-methods', () => ({
  usePaymentMethods: () => ({ lines: [], status: 'ready', online: 'off' }), paymentMethodsNotReadyMessage: () => '',
}));
vi.mock('@/lib/use-compliance-guard', () => ({
  useComplianceGuard: () => ({ guard: async (_c: string, run: () => void) => run(), checking: false, dialog: null, showLimit: vi.fn() }),
}));
vi.mock('@/lib/use-payment-flow', () => ({ usePaymentFlow: () => ({ open: vi.fn(), dialog: null, renderConfirm: () => null }) }));
vi.mock('@/components/SendDocumentDialog', () => ({ default: () => null }));
// The rail: its « À faire » slot and the « Émettre » button are what this test needs
vi.mock('@/components/invoice/InvoiceSide', () => ({
  default: ({ todoConfirm, actions }: { todoConfirm?: ReactNode; actions?: { onIssue?: () => void } }) =>
    h('aside', { className: 'rail' }, todoConfirm ?? (actions?.onIssue && h('button', { className: 'issue', onClick: actions.onIssue }, 'Émettre la facture'))),
}));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    invoices: s.invoices,
    setInvoices: (f: (prev: Invoice[]) => Invoice[]) => { s.invoices = f(s.invoices); },
    payments: [], setActivity: vi.fn(), showToast: s.showToast, clientsMap: { KAB: { name: 'Ets Kaboré', city: 'Ouaga', av: 'av-a' } },
    orgSettings: { name: 'Billio', taxRegime: 'RNI' }, invoiceTemplate: { footer: '' }, orgId: 'org-1', loading: false,
    userRole: 'admin', userLabel: 'Awa', branding: {},
  }),
}));

const { default: InvoicePage } = await import('@/pages/InvoicePage');

const draft: Invoice = { id: 'BR-1', subject: 'Audit', client: 'KAB', issued: '2026-12-01', due: '2026-12-15', amount: 1180, status: 'draft', discountPct: 0 };
const issued: Invoice = { ...draft, id: 'F-1', status: 'pending', number: 'FACT-2026-0031' };

let host: HTMLDivElement;
let root: Root;
let listState: unknown;

function List() {
  listState = useLocation().state;
  return h('p', { className: 'list' }, 'Factures');
}

async function open(id: string) {
  const app = () => h(MemoryRouter, { initialEntries: [`/invoices/${id}`] },
    h(Routes, null,
      h(Route, { path: '/invoices', element: h(List) }),
      h(Route, { path: '/invoices/:id', element: h(InvoicePage) })));
  await act(async () => { root.render(app()); });
  await act(async () => {});
  return () => act(async () => { root.render(app()); });
}
const menuItem = async (label: string) => {
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Autres actions"]')!.click(); });
  return [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent?.includes(label));
};
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label);

beforeEach(() => {
  s.invoices = [draft, issued];
  listState = undefined;
  for (const f of [s.showToast, s.trash, s.update, s.save, s.entry]) f.mockReset();
  s.trash.mockResolvedValue({ deletedAt: '2026-12-08T10:00:00Z' });
  s.entry.mockResolvedValue(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe('InvoicePage actions', () => {
  it('« Supprimer la facture »: to the trash at once, then the list shows the line', async () => {
    await open('BR-1');
    const del = await menuItem('Supprimer la facture');
    await act(async () => { del!.click(); });
    expect(s.trash).toHaveBeenCalledWith('org-1', draft);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector('.list')).not.toBeNull();
    expect(listState).toEqual({ trashedDraft: draft });
    expect(s.invoices.some(i => i.id === 'BR-1')).toBe(false);
    expect(s.showToast).not.toHaveBeenCalled();
  });

  it('stays on the draft and says why when the trash refuses', async () => {
    s.trash.mockRejectedValue(Object.assign(new Error('invoice_trash_not_allowed'), { code: '42501' }));
    await open('BR-1');
    await act(async () => { (await menuItem('Supprimer la facture'))!.click(); });
    expect(host.querySelector('.list')).toBeNull();
    expect(s.showToast).toHaveBeenCalledWith('Seuls les administrateurs suppriment les brouillons des autres.', true);
    expect(s.invoices.some(i => i.id === 'BR-1')).toBe(true);
  });

  it('« Dupliquer »: the copy’s page says « Brouillon créé »; « Annuler » trashes it and goes back', async () => {
    const copy: Invoice = { ...issued, id: 'BR-2', status: 'draft', number: undefined };
    s.save.mockResolvedValue(copy);
    const rerender = await open('F-1');
    await act(async () => { button('Dupliquer')!.click(); });
    await rerender();
    const line = host.querySelector<HTMLElement>('.rail .confirm-line');
    expect(line?.textContent).toContain('Brouillon créé');
    expect(line?.textContent).toContain('copie de FACT-2026-0031');
    expect(s.showToast).not.toHaveBeenCalled();
    await act(async () => { [...line!.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!.click(); });
    expect(s.trash).toHaveBeenCalledWith('org-1', copy);
    expect(s.invoices.some(i => i.id === 'BR-2')).toBe(false);
    await rerender();
    expect(host.textContent).toContain('FACT-2026-0031');
    expect(host.querySelector('.rail .confirm-line')).toBeNull();
  });

  it('« Émettre »: a green line with « Fermer », no « Annuler », no toast', async () => {
    s.update.mockResolvedValue({ number: 'FACT-2026-0032' });
    const rerender = await open('BR-1');
    await act(async () => { host.querySelector<HTMLButtonElement>('.issue')!.click(); });
    await rerender();
    const line = host.querySelector<HTMLElement>('.rail .confirm-line');
    expect(line?.textContent).toContain('Facture FACT-2026-0032 émise');
    expect(line?.textContent).toContain('ne peut plus être supprimée');
    expect([...line!.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Fermer']);
    expect(s.showToast).not.toHaveBeenCalled();
    expect(s.entry).toHaveBeenCalled();
  });
});
