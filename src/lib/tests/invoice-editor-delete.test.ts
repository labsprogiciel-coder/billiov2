// @vitest-environment jsdom
// The editor's « Supprimer le brouillon » (board « Commun »): no « Êtes-vous sûr ? » window and no
// success toast. The draft goes to the trash at once, leaves the app's list, and the editor goes
// back to Factures with the draft in the history state, where its row shows the green line with
// « Annuler » (InvoicesPage, InvoiceList). A refusal keeps the editor open and says why.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoice } from '@/lib/schemas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const s = vi.hoisted(() => ({
  invoices: [] as Invoice[],
  showToast: vi.fn(),
  trash: vi.fn(),
  save: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('@/lib/template-fonts', () => ({}));
vi.mock('@/lib/render-pdf', () => ({ renderInvoicePdf: vi.fn() }));
vi.mock('@/lib/api/branding', () => ({ documentImages: vi.fn() }));
vi.mock('@/lib/api/line-items', () => ({ fetchLineItems: () => Promise.resolve([{ id: 'l1', desc: 'Conseil', unit: 'unité', qty: 1, price: 1000 }]) }));
vi.mock('@/lib/api/invoices', () => ({ trashInvoiceDraft: s.trash }));
vi.mock('@/lib/api/invoice-drafts', () => ({ saveInvoiceDraft: s.save, issueSavedDraft: vi.fn(), DraftIssuedError: class extends Error {} }));
vi.mock('@/lib/api/quotes', () => ({ removeQuote: vi.fn(), updateQuote: vi.fn(), QuoteLockedError: class extends Error {} }));
vi.mock('@/lib/api/quote-drafts', () => ({ saveQuoteDraft: vi.fn() }));
vi.mock('@/lib/api/products', () => ({ createProduct: vi.fn() }));
vi.mock('@/lib/api/accounting', () => ({ recordInvoiceIssuanceEntry: vi.fn() }));
vi.mock('@/lib/api/activities', () => ({ createActivity: vi.fn() }));
vi.mock('@/lib/api/client-documents', () => ({ fetchClientDocuments: () => Promise.resolve([]) }));
vi.mock('@/lib/api/payment-settings', () => ({ fetchPaymentSettings: () => Promise.resolve(null) }));
vi.mock('@/lib/api/stock', () => ({ fetchUnits: () => Promise.resolve([]), mockStockSale: vi.fn(), stockError: () => null }));
// Not what this test is about
vi.mock('@/components/invoice/ClientPicker', () => ({ default: () => null }));
vi.mock('@/components/owner/OwnerControls', () => ({ OwnerLine: () => null }));
vi.mock('@/lib/use-stock', () => ({ useStockLevels: () => ({ levels: new Map(), loading: false }) }));
vi.mock('@/lib/use-payment-methods', () => ({
  usePaymentMethods: () => ({ lines: [], status: 'ready', online: 'off' }), paymentMethodsNotReadyMessage: () => '',
}));
vi.mock('@/lib/use-compliance-guard', () => ({
  useComplianceGuard: () => ({ guard: async (_c: string, run: () => void) => run(), checking: false, dialog: null, showLimit: vi.fn() }),
}));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    orgId: 'org-1', loading: false,
    invoices: s.invoices,
    setInvoices: (f: (prev: Invoice[]) => Invoice[]) => { s.invoices = f(s.invoices); },
    quotes: [], setQuotes: vi.fn(), products: [], setProducts: vi.fn(),
    clientsMap: { KAB: { name: 'Ets Kaboré', city: 'Ouaga', av: 'av-a' } },
    orgSettings: { name: 'Billio', taxRegime: 'RNI' }, invoiceTemplate: { footer: '' },
    setActivity: vi.fn(), showToast: s.showToast, userLabel: 'Awa', userRole: 'admin', branding: {},
  }),
}));

const { default: InvoiceEditorPage } = await import('@/pages/InvoiceEditorPage');

const draft: Invoice = { id: 'BR-1', subject: 'Audit', client: 'KAB', issued: '2026-12-01', due: '2026-12-15', amount: 1180, status: 'draft', discountPct: 0 };

let host: HTMLDivElement;
let root: Root;
let listState: unknown;

function List() {
  listState = useLocation().state;
  return h('p', { className: 'list' }, 'Factures');
}

async function open() {
  const router = createMemoryRouter([
    { path: '/invoices', element: h(List) },
    { path: '/invoices/:id/edit', element: h(InvoiceEditorPage) },
  ], { initialEntries: ['/invoices/BR-1/edit'] });
  await act(async () => { root.render(h(RouterProvider, { router })); });
  await act(async () => {});
  return router;
}
async function deleteDraft() {
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Plus d’actions"]')!.click(); });
  const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === 'Supprimer le brouillon');
  expect(item).toBeDefined();
  await act(async () => { item!.click(); });
  await act(async () => {});
}

beforeEach(() => {
  s.invoices = [draft];
  listState = undefined;
  for (const f of [s.showToast, s.trash, s.save]) f.mockReset();
  s.trash.mockResolvedValue({ deletedAt: '2026-12-08T10:00:00Z' });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe('InvoiceEditorPage « Supprimer le brouillon »', () => {
  it('puts the draft in the trash at once and goes to the list with it', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    const router = await open();
    await deleteDraft();
    expect(confirm).not.toHaveBeenCalled();
    expect(s.trash).toHaveBeenCalledTimes(1);
    expect(s.trash).toHaveBeenCalledWith('org-1', draft);
    expect(router.state.location.pathname).toBe('/invoices');
    expect(host.querySelector('.list')).not.toBeNull();
    expect(listState).toEqual({ trashedDraft: draft });
    expect(s.invoices.some(i => i.id === 'BR-1')).toBe(false);
    // No success toast, no « leave without saving? » window, nothing saved on the way out
    expect(s.showToast).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    expect(s.save).not.toHaveBeenCalled();
  });

  it('with unsaved changes: neither saves them nor asks before leaving', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    const router = await open();
    const subject = [...host.querySelectorAll('input')].find(i => i.value === 'Audit');
    expect(subject).toBeDefined();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(subject, 'Audit modifié');
      subject!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await deleteDraft();
    expect(router.state.location.pathname).toBe('/invoices');
    expect(listState).toEqual({ trashedDraft: draft });
    expect(confirm).not.toHaveBeenCalled();
    expect(s.save).not.toHaveBeenCalled();
    expect(s.showToast).not.toHaveBeenCalled();
  });

  it('stays on the draft and says why when the trash refuses', async () => {
    s.trash.mockRejectedValue(Object.assign(new Error('invoice_trash_read_only'), { code: '42501' }));
    const router = await open();
    await deleteDraft();
    expect(router.state.location.pathname).toBe('/invoices/BR-1/edit');
    expect(host.querySelector('.list')).toBeNull();
    expect(s.showToast).toHaveBeenCalledWith('Accès en lecture seule\u00a0: ce brouillon ne peut pas être supprimé.', true);
    expect(s.invoices.some(i => i.id === 'BR-1')).toBe(true);
  });
});
