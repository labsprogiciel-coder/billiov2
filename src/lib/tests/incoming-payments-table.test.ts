// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingPayment } from '@/lib/api/incoming-payments';
import type { Invoice, Payment } from '@/lib/schemas';

// « Reçus en ligne » on Paiements: where the dashboard sends the user past 3 payments to check. Each row « À vérifier »
// that can be settled has « Rapprocher » (the same dialog as the dashboard), then its green line with « Annuler ».
// Not for a mismatch, a read-only role, nor a row tied to a colleague's invoice. An out-of-date row is read again.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ fetch: vi.fn(), settle: vi.fn(), undo: vi.fn() }));
vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/api/incoming-payments', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api/incoming-payments')>()),
  fetchIncomingPayments: api.fetch, settleIncomingPayment: api.settle, undoIncomingSettlement: api.undo,
}));
const app = vi.hoisted(() => ({
  orgId: 'org-1', userLabel: 'Awa', userRole: 'member',
  invoices: [] as Invoice[], payments: [] as Payment[],
  setInvoices: vi.fn(), setPayments: vi.fn(), showToast: vi.fn(),
  clientsMap: { KB: { name: 'KOSSI BTP' } } as Record<string, { name: string }>,
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));
const NO_CREDIT_NOTES: never[] = [];
vi.mock('@/lib/use-credit-notes', () => ({ useCreditNotes: () => NO_CREDIT_NOTES }));

const N = ' ';
const row = (id: string, over: Partial<IncomingPayment> = {}): IncomingPayment => ({
  id, source: 'paygate', externalRef: `pg_${id}`, invoiceId: null, amount: 45_000, commission: 450, net: 44_550,
  status: 'to_check', detail: 'Facture introuvable', paymentId: null, payoutStatus: 'pending', receivedAt: '2026-12-06T10:00:00Z', ...over,
});
const ROWS = [
  row('in-1'),
  row('in-2', { externalRef: 'pg_2:mismatch', payoutStatus: 'none', net: 0, commission: 0 }),
  row('in-3', { invoiceId: 'I-COLLEAGUE', detail: 'Montant supérieur au solde de la facture' }),
  row('in-4', { status: 'matched', paymentId: 'PAI-0001', invoiceId: 'I44', detail: null }),
];

describe('IncomingPayments', async () => {
  const { default: IncomingPayments } = await import('@/components/sales/IncomingPayments');
  let host: HTMLDivElement;
  let root: Root;
  const render = async () => { await act(async () => { root.render(h(IncomingPayments)); }); };
  const settleButtons = () => [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="Rapprocher"]')];
  const rowOf = (ref: string) => [...host.querySelectorAll('tbody tr')].find(tr => tr.textContent?.includes(ref));

  beforeEach(() => {
    vi.clearAllMocks();
    app.userRole = 'member';
    app.invoices = [{ id: 'I44', client: 'KB', amount: 450_000, status: 'pending', issued: '2026-11-01', due: '2026-12-01', number: 'FAC-2026-0044' } as Invoice];
    api.fetch.mockResolvedValue(ROWS.map(r => ({ ...r })));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('offers « Rapprocher » only on a row this user can settle', async () => {
    await render();
    expect(settleButtons()).toHaveLength(1);
    expect(rowOf('pg_in-1')?.querySelector('button[aria-label="Rapprocher"]')).not.toBeNull();
    // a mismatch (Paygate settled nothing), a colleague's invoice: nothing to do here
    expect(rowOf('pg_2:mismatch')?.querySelector('button[aria-label="Rapprocher"]')).toBeNull();
    expect(rowOf('pg_in-3')?.querySelector('button[aria-label="Rapprocher"]')).toBeNull();
  });

  it('offers nothing to a read-only role', async () => {
    app.userRole = 'observer';
    await render();
    expect(settleButtons()).toHaveLength(0);
  });

  it('opens the dialog, nothing picked, and turns the row into its green line once settled', async () => {
    await render();
    act(() => { settleButtons()[0].click(); });
    expect(document.querySelector('.settle-dialog')).not.toBeNull();
    expect([...document.querySelectorAll<HTMLInputElement>('.settle-option input')].some(i => i.checked)).toBe(false);
    api.settle.mockResolvedValue({
      payment: { id: 'PAI-0044', client: 'KB', inv: 'I44', amount: 45_000, method: 'pispi', source: 'online', status: 'completed', date: '2026-12-06', ref: 'Paygate pg_in-1' },
      invoiceStatus: 'pending', balance: 405_000, accountingOk: true,
    });
    act(() => { document.querySelector<HTMLInputElement>('.settle-option input')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('.settle-dialog button[type="submit"]')!.click(); });
    expect(api.settle).toHaveBeenCalledWith('org-1', expect.objectContaining({ incomingId: 'in-1', invoiceId: 'I44' }));
    expect(document.querySelector('.settle-dialog')).toBeNull();
    const line = host.querySelector('tr.confirm-row');
    expect(line?.textContent).toContain(`45${N}000${N}F rapproché · FAC-2026-0044`);
    expect(line?.querySelector('td')?.getAttribute('colspan')).toBe('8');
    expect(rowOf('pg_in-1')).toBeUndefined();
  });

  it('reads the rows again when the payment was settled meanwhile by someone else', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { IncomingSettleError } = await import('@/lib/api/incoming-payments');
    await render();
    expect(api.fetch).toHaveBeenCalledTimes(1);
    act(() => { settleButtons()[0].click(); });
    api.settle.mockRejectedValue(new IncomingSettleError('already_matched'));
    api.fetch.mockResolvedValue(ROWS.map(r => r.id === 'in-1' ? { ...r, status: 'matched' as const, paymentId: 'PAI-0050', detail: null } : { ...r }));
    act(() => { document.querySelector<HTMLInputElement>('.settle-option input')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('.settle-dialog button[type="submit"]')!.click(); });
    expect(document.querySelector('.settle-dialog')).toBeNull();
    expect(app.showToast).toHaveBeenCalledWith('Ce paiement vient d’être rapproché.', true);
    expect(api.fetch).toHaveBeenCalledTimes(2);
    expect(settleButtons()).toHaveLength(0);
  });
});
