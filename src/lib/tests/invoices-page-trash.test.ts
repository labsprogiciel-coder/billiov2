// @vitest-environment jsdom
// The handoff from « Supprimer » (on the invoice page or in the editor) to the Factures list: the
// list reads location.state.trashedDraft once, gives it to InvoiceList (its green line with
// « Annuler »), and clears the history state, so neither « back » nor a reload shows it again.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoice } from '@/lib/schemas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const s = vi.hoisted(() => ({ trashedSeen: [] as (string | null)[] }));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('@/lib/template-fonts', () => ({}));
vi.mock('@/lib/render-pdf', () => ({ renderInvoicePdf: vi.fn() }));
vi.mock('@/lib/api/branding', () => ({ documentImages: vi.fn() }));
vi.mock('@/lib/api/payment-links', () => ({ paymentUrlForInvoice: vi.fn() }));
vi.mock('@/lib/api/line-items', () => ({ fetchLineItems: vi.fn() }));
vi.mock('@/lib/api/invoices', () => ({ claimOriginal: vi.fn() }));
vi.mock('@/lib/use-payment-methods', () => ({
  usePaymentMethods: () => ({ lines: [], status: 'ready', online: 'off' }), paymentMethodsNotReadyMessage: () => '',
}));
vi.mock('@/components/Page', () => ({ default: ({ children }: { children?: unknown }) => h('main', null, children as never) }));
// The list itself (and its green line) is tested in invoice-list.test.ts: here, what it is given
vi.mock('@/components/sales/InvoiceList', () => ({
  default: ({ trashed }: { trashed?: Invoice }) => {
    s.trashedSeen.push(trashed?.id ?? null);
    return h('p', { className: 'trashed' }, trashed ? `Brouillon supprimé ${trashed.id}` : '');
  },
}));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    invoices: [], setInvoices: vi.fn(), showToast: vi.fn(), clientsMap: {}, orgSettings: { name: 'Billio' }, invoiceTemplate: {},
    orgId: 'org-1', loading: false, branding: {}, userRole: 'admin',
  }),
}));

const { default: InvoicesPage } = await import('@/pages/InvoicesPage');

const draft: Invoice = { id: 'BR-1', subject: 'Audit', client: 'KAB', issued: '2026-12-01', due: '2026-12-15', amount: 1180, status: 'draft', discountPct: 0 };

let host: HTMLDivElement;
let root: Root;
let nav: NavigateFunction;
let state: unknown;

function Probe() {
  nav = useNavigate();
  state = useLocation().state;
  return null;
}

async function render(initial: { pathname: string; state?: unknown }) {
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [initial] },
      h(Probe),
      h(Routes, null,
        h(Route, { path: '/invoices', element: h(InvoicesPage) }),
        h(Route, { path: '/invoices/:id', element: h('p', { className: 'detail' }, 'Facture') }))));
  });
  await act(async () => {});
}

beforeEach(() => {
  s.trashedSeen = [];
  state = undefined;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('InvoicesPage: the draft just deleted', () => {
  it('shows its green line, then clears the history state', async () => {
    await render({ pathname: '/invoices', state: { trashedDraft: draft } });
    expect(host.querySelector('.trashed')?.textContent).toBe('Brouillon supprimé BR-1');
    expect(state).toBeNull();
    // Still shown while the page stays (the state cleared does not take it away)
    expect(s.trashedSeen.at(-1)).toBe('BR-1');
  });

  it('does not show it again after « back » or a reload', async () => {
    await render({ pathname: '/invoices', state: { trashedDraft: draft } });
    await act(async () => { nav('/invoices/F-1'); });
    expect(host.querySelector('.detail')).not.toBeNull();
    s.trashedSeen = [];
    await act(async () => { nav(-1); });
    await act(async () => {});
    expect(host.querySelector('.trashed')?.textContent).toBe('');
    expect(s.trashedSeen.every(id => id === null)).toBe(true);
  });

  it('shows nothing when no draft was deleted', async () => {
    await render({ pathname: '/invoices' });
    expect(host.querySelector('.trashed')?.textContent).toBe('');
    expect(s.trashedSeen.every(id => id === null)).toBe(true);
  });
});
