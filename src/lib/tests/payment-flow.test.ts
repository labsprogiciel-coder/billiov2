// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNTING_FAILED_SUB, SETTLED_SUB, UNDO_ACCOUNTING_FAILED, fcfa, paymentConfirmSub, paymentConfirmText, paymentOutcomeSub,
  invoiceWithholding, paymentDialogInvoice, reminderConfirmSub, reminderConfirmText, settleErrorMessage, undoErrorMessage, withCountdownHint,
} from '@/lib/payment-flow';
import type { Invoice, Payment } from '@/lib/schemas';

// The shared « Encaisser » flow: the wording of its confirmation line, its errors, and the hook
// that saves a payment, shows the line and takes it back with « Annuler ».

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ settle: vi.fn(), undo: vi.fn() }));
vi.mock('@/lib/api/payments', () => ({ settleInvoicePayment: api.settle, undoInvoicePayment: api.undo }));
const lineApi = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/lib/api/line-items', () => ({ fetchLineItems: lineApi.fetch }));

const app = vi.hoisted(() => ({
  orgId: 'org-1', userLabel: 'Awa',
  invoices: [] as Invoice[], payments: [] as Payment[],
  setInvoices: vi.fn(), setPayments: vi.fn(), showToast: vi.fn(),
  orgSettings: { taxRegime: 'RNI' } as { taxRegime?: string },
  clientsMap: { 'C-01': { withholdingScenario: 'resident-with-ifu' } } as Record<string, { withholdingScenario?: string }>,
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));

const N = ' ';
const G = (450000).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0'); // « 450 000 » as fmt writes it (normal-width no-break space)

describe('paymentConfirmText', () => {
  const p = { amount: 450000, invoiceRef: 'FAC-0144', balance: 0, method: 'momo' as const };

  it('says the invoice is settled', () => {
    expect(paymentConfirmText(p)).toBe(`Paiement de ${G}${N}F${N}CFA enregistré · FAC-0144 soldée`);
  });

  it('says what is left on a partial payment', () => {
    expect(paymentConfirmText({ ...p, balance: 500000 }))
      .toBe(`Paiement de ${G}${N}F${N}CFA enregistré · FAC-0144 · reste ${fcfa(500000)}`);
  });

  it('words it as Paiements does with « encashed »', () => {
    expect(paymentConfirmText(p, 'encashed')).toBe(`Encaissé ${fcfa(450000)} · Mobile Money · FAC-0144 soldée`);
    expect(paymentConfirmText({ ...p, balance: 10 }, 'encashed')).toBe(`Encaissé ${fcfa(450000)} · Mobile Money · FAC-0144 · reste ${fcfa(10)}`);
  });

  it('keeps it short for the narrow rails, the outcome going in the grey line', () => {
    expect(paymentConfirmText(p, 'short')).toBe(`Mobile Money ${fcfa(450000)} enregistré`);
    expect(paymentOutcomeSub(p)).toBe('Facture soldée');
    expect(paymentOutcomeSub({ ...p, balance: 10 })).toBe(`reste ${fcfa(10)}`);
    expect(paymentOutcomeSub(p, true)).toBe('FAC-0144 soldée');
    expect(paymentOutcomeSub({ ...p, balance: 10 }, true)).toBe(`FAC-0144 · reste ${fcfa(10)}`);
  });
});

describe('paymentConfirmSub', () => {
  it('keeps the caller’s line when the books are fine', () => {
    expect(paymentConfirmSub(true, SETTLED_SUB)).toBe(SETTLED_SUB);
    expect(paymentConfirmSub(true, undefined)).toBeUndefined();
  });
  it('warns when the journal entry failed', () => {
    expect(paymentConfirmSub(false, SETTLED_SUB)).toBe(ACCOUNTING_FAILED_SUB);
  });
  it('uses French spacing', () => {
    expect(SETTLED_SUB).toBe(`La ligne rejoint «${N}Réglé${N}» dans 8${N}s`);
  });
});

describe('error messages', () => {
  it('keeps an Error’s message, else a plain fallback', () => {
    expect(settleErrorMessage(new Error('Le montant dépasse le reste à payer de la facture.'))).toBe('Le montant dépasse le reste à payer de la facture.');
    expect(settleErrorMessage('boom')).toBe('Le paiement n\'a pas été enregistré. Réessayez.');
    expect(undoErrorMessage(new Error('Trop tard pour annuler ce paiement.'))).toBe('Trop tard pour annuler ce paiement.');
    expect(undoErrorMessage(new Error(''))).toBe('L’annulation a échoué.');
  });
});

describe('paymentDialogInvoice', () => {
  it('takes completed payments and credit notes off the amount', () => {
    const payments = [
      { id: 'P1', inv: 'I1', amount: 100, status: 'completed' },
      { id: 'P2', inv: 'I1', amount: 50, status: 'pending' },
      { id: 'P3', inv: 'I2', amount: 999, status: 'completed' },
    ] as Payment[];
    expect(paymentDialogInvoice({ id: 'I1', number: 'FAC-0001', amount: 1000, due: '2026-12-01' }, { payments, clientName: 'SONABEL', creditNotes: [{ invoiceId: 'I1', amount: 200 }] }))
      .toEqual({ id: 'I1', ref: 'FAC-0001', clientName: 'SONABEL', balance: 700, due: '2026-12-01', withholding: undefined });
  });
});

describe('reminder line', () => {
  it('names the client, the channel and the invoice', () => {
    expect(reminderConfirmText('Kossi BTP')).toBe('Relance préparée pour Kossi BTP');
    expect(reminderConfirmSub('email', 'FAC-0144')).toBe('par email · FAC-0144');
    expect(reminderConfirmSub('whatsapp', 'FAC-0144')).toBe('par WhatsApp · FAC-0144');
  });

  it('says how long the dashboard confirmation stays', () => {
    expect(withCountdownHint('par WhatsApp · INV-0041', 8000)).toBe('par WhatsApp · INV-0041 · la ligne disparaît dans 8 s');
  });
});

describe('usePaymentFlow', async () => {
  const { usePaymentFlow } = await import('@/lib/use-payment-flow');
  type Flow = ReturnType<typeof usePaymentFlow>;
  let host: HTMLDivElement;
  let root: Root;
  let flow: Flow;
  const onPaid = vi.fn(), onUndone = vi.fn(), onExpire = vi.fn();
  function Probe() {
    flow = usePaymentFlow({ onPaid, onUndone, onExpire });
    return h('div', null, flow.renderConfirm('I1'), flow.dialog);
  }
  const invoice = { id: 'I1', ref: 'FAC-0144', clientName: 'SONABEL', balance: 450000 };
  const values = { invoiceId: 'I1', method: 'cash' as const, amount: 450000, ref: '', date: '2026-12-07', tvaRetenue: 0, serviceWithholding: 15000 };
  const settled = (over: Record<string, unknown> = {}) => ({
    payment: { id: 'PAI-0001', client: '', inv: 'I1', amount: 450000 }, invoiceStatus: 'paid', balance: 0, accountingOk: true, ...over,
  });

  /** Opens the dialog and saves through the dialog's own onSubmit. */
  async function pay() {
    act(() => { flow.open(invoice); });
    expect(flow.isOpen).toBe(true);
    const dialog = flow.dialog as { props: { onSubmit: (v: typeof values) => Promise<void> } };
    await act(async () => { await dialog.props.onSubmit(values); });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    app.invoices = [{ id: 'I1', client: 'C-01' } as Invoice];
    host = document.createElement('div');
    root = createRoot(host);
    act(() => { root.render(h(Probe)); });
  });
  afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

  it('gives the dialog a reader of the « Retenues » from the invoice’s lines, the same wherever it opens', async () => {
    lineApi.fetch.mockResolvedValue([{ qty: 1, price: 1_000_000 }]);
    app.invoices = [{ id: 'I1', client: 'C-01', discountPct: 10 } as Invoice];
    act(() => { flow.open(invoice); });
    const load = (flow.dialog as { props: { loadWithholding: (id: string) => Promise<unknown> } }).props.loadWithholding;
    await expect(load('I1')).resolves.toEqual({ chargesVat: true, vatAmount: 162_000, netHT: 900_000, scenario: 'resident-with-ifu' });
    expect(lineApi.fetch).toHaveBeenCalledWith('org-1', { invoiceId: 'I1' });
    await expect(load('unknown')).resolves.toBeUndefined();
    act(() => { flow.openPicker([invoice]); });
    expect((flow.dialog as { props: { loadWithholding?: unknown } }).props.loadWithholding).toBe(load);
  });

  it('saves, updates the app’s data, closes the dialog and shows the line', async () => {
    api.settle.mockResolvedValue(settled());
    await pay();
    expect(api.settle).toHaveBeenCalledWith('org-1', expect.objectContaining({ invoiceId: 'I1', ref: 'Espèces', clientName: 'SONABEL', recordedBy: 'Awa', serviceWithholding: 15000 }));
    expect(flow.isOpen).toBe(false);
    const c = flow.confirmation('I1');
    expect(c?.text).toBe(`Paiement de ${G}${N}F${N}CFA enregistré · FAC-0144 soldée`);
    expect(c?.sub).toBe(SETTLED_SUB);
    expect(onPaid).toHaveBeenCalledWith(c);
    // the payment gets the invoice's client when the database didn't say
    const addPayment = app.setPayments.mock.calls[0][0] as (p: Payment[]) => Payment[];
    expect(addPayment([])[0]).toMatchObject({ id: 'PAI-0001', client: 'C-01' });
    expect(host.textContent).toContain('Annuler');
  });

  it('says so when the journal entry failed', async () => {
    api.settle.mockResolvedValue(settled({ accountingOk: false }));
    await pay();
    expect(flow.confirmation('I1')?.sub).toBe(ACCOUNTING_FAILED_SUB);
  });

  it('keeps the dialog open with the error when saving fails', async () => {
    api.settle.mockRejectedValue(new Error('Cette facture n\'est plus en attente de paiement.'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => { flow.open(invoice); });
    const dialog = flow.dialog as { props: { onSubmit: (v: typeof values) => Promise<void> } };
    await expect(dialog.props.onSubmit(values)).rejects.toThrow('Cette facture n\'est plus en attente de paiement.');
    expect(flow.confirmation('I1')).toBeUndefined();
  });

  it('« Annuler » undoes with the entry flag and the withholdings, then drops the line', async () => {
    api.settle.mockResolvedValue(settled({ accountingOk: false }));
    api.undo.mockResolvedValue({ invoiceStatus: 'pending', balance: 450000, accountingOk: true });
    await pay();
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!;
    await act(async () => { button.click(); });
    expect(api.undo).toHaveBeenCalledWith('org-1', expect.objectContaining({
      paymentId: 'PAI-0001', invoiceId: 'I1', clientName: 'SONABEL', entryPosted: false, serviceWithholding: 15000, tvaRetenue: 0,
    }));
    expect(flow.confirmation('I1')).toBeUndefined();
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(app.showToast).not.toHaveBeenCalled();
  });

  it('warns when the counter-entry failed', async () => {
    api.settle.mockResolvedValue(settled());
    api.undo.mockResolvedValue({ invoiceStatus: 'pending', balance: 450000, accountingOk: false });
    await pay();
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!;
    await act(async () => { button.click(); });
    expect(app.showToast).toHaveBeenCalledWith(UNDO_ACCOUNTING_FAILED, true);
  });

  it('shows an undo refusal in the line, which stays', async () => {
    api.settle.mockResolvedValue(settled());
    api.undo.mockRejectedValue(new Error('Trop tard pour annuler ce paiement.'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await pay();
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!;
    await act(async () => { button.click(); });
    expect(host.textContent).toContain('Annulation impossible : Trop tard pour annuler ce paiement.');
    expect(flow.confirmation('I1')).toBeDefined();
  });

  it('drops the line after 8 s and tells the caller', async () => {
    api.settle.mockResolvedValue(settled());
    await pay();
    act(() => { vi.advanceTimersByTime(8000); });
    expect(flow.confirmation('I1')).toBeUndefined();
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('keeps one line per invoice, several invoices at once', async () => {
    api.settle.mockResolvedValueOnce(settled()).mockResolvedValueOnce(settled({ payment: { id: 'PAI-0002', client: 'C-02', inv: 'I2' } }));
    await pay();
    act(() => { flow.open({ ...invoice, id: 'I2', ref: 'FAC-0145' }); });
    const dialog = flow.dialog as { props: { onSubmit: (v: typeof values) => Promise<void> } };
    await act(async () => { await dialog.props.onSubmit({ ...values, invoiceId: 'I2' }); });
    expect(flow.confirmations.map(c => c.invoiceId)).toEqual(['I2', 'I1']);
  });
});

describe('invoiceWithholding', () => {
  it('gives the dialog the VAT and the net amount of the lines, after the discount', () => {
    const lines = [{ qty: 2, price: 500_000 }, { qty: 1, price: 0 }];
    expect(invoiceWithholding(lines, { discountPct: 10, taxRegime: 'RNI', scenario: 'resident-with-ifu' }))
      .toEqual({ chargesVat: true, vatAmount: 162_000, netHT: 900_000, scenario: 'resident-with-ifu' });
  });
  it('has no VAT to withhold when the organisation does not charge it', () => {
    expect(invoiceWithholding([{ qty: 1, price: 100_000 }], { taxRegime: 'CME' }))
      .toMatchObject({ chargesVat: false, vatAmount: 0, netHT: 100_000, scenario: undefined });
  });
});
