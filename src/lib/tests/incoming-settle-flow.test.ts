// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNTING_FAILED_SUB, UNDO_ACCOUNTING_FAILED, incomingSettledSub, incomingSettledText } from '@/lib/payment-flow';
import type { Invoice, Payment } from '@/lib/schemas';

// « Rapprocher » in place (dashboard, Paiements): the wording of its green line, and the hook that always asks
// which invoice the payment received online settles (no automatic suggestion, not even its own invoice), then
// takes it back with « Annuler ». A refusal for an out-of-date row closes the dialog and tells the caller.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ settle: vi.fn(), undo: vi.fn() }));
vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/api/incoming-payments', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api/incoming-payments')>()),
  settleIncomingPayment: api.settle, undoIncomingSettlement: api.undo,
}));

const app = vi.hoisted(() => ({
  orgId: 'org-1', userLabel: 'Awa',
  invoices: [] as Invoice[], payments: [] as Payment[],
  setInvoices: vi.fn(), setPayments: vi.fn(), showToast: vi.fn(),
  clientsMap: { KB: { name: 'KOSSI BTP' }, FN: { name: 'Faso Négoce' } } as Record<string, { name: string }>,
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));

const N = ' ';

describe('the line', () => {
  it('says what was settled and what became of the invoice', () => {
    expect(incomingSettledText(450_000, 'FAC-2026-0044')).toBe(`450${N}000${N}F rapproché · FAC-2026-0044`);
    expect(incomingSettledSub(0)).toBe(`Facture passée en «${N}Payée${N}»`);
    expect(incomingSettledSub(50_000)).toBe(`Reste 50${N}000${N}F à encaisser`);
  });
});

describe('useIncomingSettleFlow', async () => {
  const { useIncomingSettleFlow } = await import('@/lib/use-incoming-settle-flow');
  type Flow = ReturnType<typeof useIncomingSettleFlow>;
  let host: HTMLDivElement;
  let root: Root;
  let flow: Flow;
  const onSettled = vi.fn(), onUndone = vi.fn(), onExpire = vi.fn(), onStale = vi.fn();
  function Probe() {
    flow = useIncomingSettleFlow({ onSettled, onUndone, onExpire, onStale });
    return h('div', null, flow.renderConfirm('in-1'), flow.dialog);
  }
  const payment = { id: 'in-1', amount: 450_000, invoiceId: 'I44' as string | null, receivedAt: '2026-12-06T10:00:00Z' };
  const settled = (over: Record<string, unknown> = {}) => ({
    payment: { id: 'PAI-0044', client: '', inv: 'I44', amount: 450_000, method: 'pispi', source: 'online', status: 'completed', date: '2026-12-06', ref: 'Paygate pg_1' },
    invoiceStatus: 'paid', balance: 0, accountingOk: true, ...over,
  });
  const inv = (id: string, client: string, amount: number, status: Invoice['status'], issued = '2026-11-01') =>
    ({ id, client, amount, status, issued, number: `FAC-2026-00${id.slice(1)}`, due: '2026-12-01' }) as Invoice;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    app.invoices = [inv('I44', 'KB', 450_000, 'overdue'), inv('I45', 'FN', 900_000, 'pending', '2026-11-20'), inv('I46', 'FN', 100_000, 'pending'), inv('I47', 'FN', 900_000, 'draft')];
    app.payments = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => { root.render(h(Probe)); });
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

  /** Opens the dialog for this payment and picks this invoice in it. */
  const settleOn = async (invoiceId: string, p = payment) => {
    act(() => { flow.open(p); });
    const dialog = flow.dialog as { props: { onSubmit: (id: string) => Promise<void> } };
    await act(async () => { await dialog.props.onSubmit(invoiceId); });
  };

  it('asks even when its own invoice could take it: listed, never picked, nothing settled before the user chooses', async () => {
    act(() => { flow.open(payment); });
    expect(api.settle).not.toHaveBeenCalled();
    expect(flow.dialog).not.toBeNull();
    const options = [...document.querySelectorAll<HTMLLabelElement>('.settle-option')];
    expect(options.map(o => o.querySelector('.settle-ref')?.textContent)).toContain('FAC-2026-0044');
    expect(options.some(o => o.querySelector('input')!.checked)).toBe(false);

    api.settle.mockResolvedValue(settled());
    const dialog = flow.dialog as { props: { onSubmit: (id: string) => Promise<void> } };
    await act(async () => { await dialog.props.onSubmit('I44'); });
    expect(api.settle).toHaveBeenCalledWith('org-1', expect.objectContaining({
      incomingId: 'in-1', invoiceId: 'I44', clientName: 'KOSSI BTP', recordedBy: 'Awa', balanceBefore: 450_000,
    }));
    expect(flow.dialog).toBeNull();
    const c = flow.confirmation('in-1');
    expect(c?.text).toBe(`450${N}000${N}F rapproché · FAC-2026-0044`);
    expect(host.textContent).toContain(`Facture passée en «${N}Payée${N}» · la ligne disparaît dans 8 s`);
    expect(host.textContent).toContain('Annuler');
    expect(onSettled).toHaveBeenCalledWith(c);
    const addPayment = app.setPayments.mock.calls[0][0] as (p: Payment[]) => Payment[];
    expect(addPayment([])[0]).toMatchObject({ id: 'PAI-0044', client: 'KB', source: 'online' });
    const setStatus = app.setInvoices.mock.calls[0][0] as (i: Invoice[]) => Invoice[];
    expect(setStatus(app.invoices).find(i => i.id === 'I44')?.status).toBe('paid');
  });

  it('asks which invoice when it has none, listing open issued invoices only, nothing picked', async () => {
    act(() => { flow.open({ ...payment, invoiceId: null }); });
    expect(api.settle).not.toHaveBeenCalled();
    const options = [...document.querySelectorAll<HTMLLabelElement>('.settle-option')];
    // latest first; the draft is not there
    expect(options.map(o => o.querySelector('.settle-ref')?.textContent)).toEqual(['FAC-2026-0045', 'FAC-2026-0044', 'FAC-2026-0046']);
    expect(options.map(o => o.querySelector('input')!.disabled)).toEqual([false, false, true]);
    expect(options[2].title).toBe('Montant supérieur au reste dû');
    expect(options.some(o => o.querySelector('input')!.checked)).toBe(false);
    const submit = [...document.querySelectorAll('button')].find(b => b.textContent === 'Rapprocher')!;
    expect(submit.disabled).toBe(true);
    expect(document.querySelector('.inv-modal-title')?.textContent).toBe(`Rapprocher 450${N}000${N}F reçu le 06/12`);

    api.settle.mockResolvedValue(settled({ invoiceStatus: 'pending', balance: 450_000 }));
    const dialog = flow.dialog as { props: { onSubmit: (id: string) => Promise<void> } };
    await act(async () => { await dialog.props.onSubmit('I45'); });
    expect(api.settle).toHaveBeenCalledWith('org-1', expect.objectContaining({ invoiceId: 'I45', clientName: 'Faso Négoce', balanceBefore: 900_000 }));
    expect(flow.dialog).toBeNull();
    expect(flow.confirmation('in-1')?.sub).toBe(`Reste 450${N}000${N}F à encaisser`);
  });

  it('keeps the dialog open with the refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.settle.mockRejectedValue(new Error('Le montant dépasse le reste dû de la facture.'));
    act(() => { flow.open({ ...payment, invoiceId: null }); });
    const dialog = flow.dialog as { props: { onSubmit: (id: string) => Promise<void> } };
    await expect(dialog.props.onSubmit('I45')).rejects.toThrow('Le montant dépasse le reste dû de la facture.');
    expect(flow.confirmation('in-1')).toBeUndefined();
    expect(flow.dialog).not.toBeNull();
    expect(onStale).not.toHaveBeenCalled();
  });

  it.each(['already_matched', 'incoming_not_found', 'not_settleable', 'other_owner'])(
    'closes the dialog, says why and tells the caller when the row is out of date (%s)', async hint => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { IncomingSettleError, SETTLE_INCOMING_ERRORS } = await import('@/lib/api/incoming-payments');
      api.settle.mockRejectedValue(new IncomingSettleError(hint));
      await settleOn('I45');
      expect(flow.dialog).toBeNull();
      expect(app.showToast).toHaveBeenCalledWith(SETTLE_INCOMING_ERRORS[hint], true);
      expect(onStale).toHaveBeenCalledWith('in-1');
      expect(flow.confirmation('in-1')).toBeUndefined();
      expect(app.setPayments).not.toHaveBeenCalled();
    });

  it('says so when the journal entry failed', async () => {
    api.settle.mockResolvedValue(settled({ accountingOk: false }));
    await settleOn('I44');
    expect(flow.confirmation('in-1')?.sub).toBe(ACCOUNTING_FAILED_SUB);
  });

  it('« Annuler » takes it back, puts the invoice back as it was and drops the line', async () => {
    api.settle.mockResolvedValue(settled({ accountingOk: false }));
    api.undo.mockResolvedValue({ invoiceStatus: 'pending', balance: 450_000, accountingOk: true });
    await settleOn('I44');
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!;
    await act(async () => { button.click(); });
    expect(api.undo).toHaveBeenCalledWith('org-1', expect.objectContaining({ incomingId: 'in-1', invoiceId: 'I44', clientName: 'KOSSI BTP', entryPosted: false }));
    const dropPayment = app.setPayments.mock.calls[1][0] as (p: Payment[]) => Payment[];
    expect(dropPayment([{ id: 'PAI-0044' } as Payment, { id: 'PAI-1' } as Payment]).map(p => p.id)).toEqual(['PAI-1']);
    const restore = app.setInvoices.mock.calls[1][0] as (i: Invoice[]) => Invoice[];
    expect(restore(app.invoices).find(i => i.id === 'I44')?.status).toBe('overdue');
    expect(flow.confirmation('in-1')).toBeUndefined();
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
    expect(app.showToast).not.toHaveBeenCalled();
  });

  it('warns when the counter-entry failed', async () => {
    api.settle.mockResolvedValue(settled());
    api.undo.mockResolvedValue({ invoiceStatus: 'pending', balance: 450_000, accountingOk: false });
    await settleOn('I44');
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!;
    await act(async () => { button.click(); });
    expect(app.showToast).toHaveBeenCalledWith(UNDO_ACCOUNTING_FAILED, true);
  });

  it('drops the line after 8 s and tells the caller', async () => {
    api.settle.mockResolvedValue(settled());
    await settleOn('I44');
    act(() => { vi.advanceTimersByTime(8000); });
    expect(flow.confirmation('in-1')).toBeUndefined();
    expect(onExpire).toHaveBeenCalledWith(expect.objectContaining({ incomingId: 'in-1', invoiceId: 'I44', paymentId: 'PAI-0044' }));
  });
});
