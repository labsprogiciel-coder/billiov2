// @vitest-environment jsdom
// Paiements, lot 2, on screen: « À encaisser » (5 rows, late first, icon
// buttons, green line in place) and « Rapprocher » in the payments table,
// with its green line and « Annuler ».
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoice, Payment } from '@/lib/schemas';
import type { PaymentFlow } from '@/lib/use-payment-flow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ reconcile: vi.fn() }));
vi.mock('@/lib/api/payments', () => ({ setPaymentReconciled: api.reconcile }));
const remind = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@/lib/use-reminder-flow', () => ({
  useReminderFlow: () => ({ open: remind.open, preparing: null, dialog: null, confirmation: () => undefined, renderConfirm: () => null }),
}));
vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => ({ postable: true, writable: true }) }));

const app = vi.hoisted(() => ({
  orgId: 'org-1',
  payments: [] as Payment[],
  invoices: [] as Invoice[],
  clientsMap: { C1: { name: 'SONABEL' } } as Record<string, { name: string }>,
  setPayments: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));

const { default: ToCollect } = await import('@/components/sales/ToCollect');
const { default: PaymentList } = await import('@/components/sales/PaymentList');
const { toCollect } = await import('@/lib/payments-page');

const inv = (id: string, over: Partial<Invoice> = {}): Invoice =>
  ({ id, number: id, subject: '', client: 'C1', issued: '2026-11-01', due: '2099-12-20', amount: 100_000, status: 'pending', discountPct: 0, ...over } as Invoice);
const pay = (id: string, over: Partial<Payment> = {}): Payment =>
  ({ id, date: '2026-12-03', client: 'C1', inv: 'FAC-1', method: 'momo', ref: 'R1', amount: 1_250_000, status: 'completed', source: 'manual', ...over } as Payment);

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});
const buttons = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(b => b.getAttribute('aria-label') === label || b.textContent === label);

describe('À encaisser', () => {
  const invoices = [
    ...[0, 1, 2, 3, 4].map(i => inv(`FAC-0${i}`, { due: `2099-01-0${i + 1}` })),
    inv('FAC-L1', { due: '2026-01-01', status: 'overdue' }),
    inv('FAC-L2', { due: '2026-02-01', status: 'overdue' }),
  ];
  const items = toCollect(invoices, [], [], '2026-12-07');
  const flow = (confirmed?: string): PaymentFlow => ({
    open: vi.fn(), openPicker: vi.fn(), close: vi.fn(), isOpen: false, dialog: null, confirmations: [], dismiss: vi.fn(),
    confirmation: id => (id === confirmed ? ({ invoiceId: id } as ReturnType<PaymentFlow['confirmation']>) : undefined),
    renderConfirm: id => h('tr', { key: id, className: 'confirm-row' }, h('td', { colSpan: 4 }, `Encaissé · ${id}`)),
  });
  const render = (pay: PaymentFlow, onEncash = vi.fn()) => act(() => root.render(h(ToCollect, {
    items, open: items, pay, onEncash, clientName: () => 'SONABEL', onOpen: vi.fn(), writable: true,
  })));

  it('shows 5 rows, the late ones first, then « Voir les N autres »', () => {
    render(flow());
    const rows = Array.from(document.querySelectorAll('.tc-table tbody tr'));
    expect(rows).toHaveLength(5);
    expect(rows[0].textContent).toContain('FAC-L1');
    expect(rows[1].textContent).toContain('FAC-L2');
    expect(rows[0].querySelector('.tc-when')!.className).toContain('late');
    expect(document.querySelector('.pl-card-sub')!.textContent).toMatch(/7\u00a0factures/);
    act(() => { buttons('Voir les 2 autres')[0].click(); });
    expect(document.querySelectorAll('.tc-table tbody tr')).toHaveLength(7);
    expect(buttons('Voir moins')).toHaveLength(1);
  });

  it('offers « Relancer » on late rows only, and « Encaisser » on each', () => {
    const onEncash = vi.fn();
    render(flow(), onEncash);
    expect(buttons('Encaisser')).toHaveLength(5);
    expect(buttons('Relancer')).toHaveLength(2);
    act(() => { buttons('Encaisser')[0].click(); });
    expect(onEncash).toHaveBeenCalledWith(items[0]);
    act(() => { buttons('Relancer')[1].click(); });
    expect(remind.open).toHaveBeenCalledWith('FAC-L2');
  });

  it('puts the green line in place of the row, even past the first five', () => {
    render(flow('FAC-04'));
    const text = document.querySelector('.tc-table')!.textContent!;
    expect(text).toContain('Encaissé · FAC-04');
    expect(document.querySelectorAll('.tc-table tbody tr')).toHaveLength(6);
  });
});

describe('Rapprocher', () => {
  const render = () => act(() => root.render(h(MemoryRouter, null, h(PaymentList, { onShownChange: () => {} }))));

  it('groups « À rapprocher » first and folds « Rapprochés »; the icon gives a green line that « Annuler » takes back', async () => {
    const p = pay('PAI-1');
    app.payments = [p, pay('PAI-2', { reconciledAt: '2026-12-04T10:00:00Z' })];
    app.invoices = [inv('FAC-1', { number: 'FAC-0131' } as Partial<Invoice>)];
    const saved = { ...p, reconciledAt: '2026-12-07T10:00:00Z' };
    api.reconcile.mockResolvedValueOnce(saved).mockResolvedValueOnce(p);
    render();
    const headers = Array.from(document.querySelectorAll('.dt-table tbody tr')).map(r => r.textContent ?? '');
    expect(headers[0]).toContain('À rapprocher');
    expect(document.body.textContent).toContain('Rapprochés');
    // Rapprochés folded: its row is not shown
    expect(buttons('Retirer le rapprochement')).toHaveLength(0);

    await act(async () => { buttons('Rapprocher')[0].click(); });
    expect(api.reconcile).toHaveBeenCalledWith('org-1', p, true);
    expect(app.setPayments).toHaveBeenCalled();
    const line = document.querySelector('.pl-confirm')!;
    expect(line.textContent).toContain('Rapproché avec le relevé');
    expect(line.textContent).toContain('SONABEL');

    await act(async () => { buttons('Annuler')[0].click(); });
    expect(api.reconcile).toHaveBeenLastCalledWith('org-1', p, false);
    expect(document.querySelector('.pl-confirm')).toBeNull();
  });

  it('lists « En attente ou échoués » before the folded « Rapprochés », which comes last', () => {
    app.payments = [
      pay('PAI-1'),
      pay('PAI-2', { reconciledAt: '2026-12-04T10:00:00Z' }),
      pay('PAI-3', { status: 'pending' }),
      pay('PAI-4', { status: 'failed' }),
    ];
    render();
    const labels = Array.from(document.querySelectorAll('.dt-group-label')).map(l => l.textContent);
    expect(labels).toEqual(['À rapprocher', 'En attente ou échoués', 'Rapprochés']);
  });

  it('shows the method chips with their counts', () => {
    app.payments = [pay('PAI-1'), pay('PAI-2', { method: 'cash' }), pay('PAI-3', { method: 'cheque' })];
    render();
    const chips = Array.from(document.querySelectorAll('.dt-chip')).map(c => c.textContent);
    expect(chips).toEqual(['Tous', 'Mobile Money (1)', 'Virement (0)', 'Espèces et chèques (2)']);
  });

  it('says so when it could not be saved', async () => {
    app.payments = [pay('PAI-1')];
    api.reconcile.mockRejectedValueOnce(new Error('denied'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render();
    await act(async () => { buttons('Rapprocher')[0].click(); });
    expect(app.showToast).toHaveBeenCalledWith(expect.stringContaining('rapprochement'), true);
    expect(document.querySelector('.pl-confirm')).toBeNull();
  });
});
