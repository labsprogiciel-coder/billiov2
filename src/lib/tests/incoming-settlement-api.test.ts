import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// « Rapprocher » a payment received online from the dashboard (settleIncomingPayment) and its « Annuler »
// (undoIncomingSettlement): the calls to settle_incoming_payment / undo_incoming_settlement, their refusals in
// French, and the journal entry written and reversed as for any payment (REG-<invoice> / ANN-REG-<invoice>).

const sb = vi.hoisted(() => {
  const inserts: Array<{ table: string; row: unknown }> = [];
  const singles: Record<string, unknown> = {
    journals:        { id: 'J-BQ' },
    fiscal_periods:  { id: 'FP-12', status: 'open' },
    journal_entries: { id: 'E-1' },
  };
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'update', 'delete', 'order', 'limit']) chain[m] = () => chain;
    chain.insert = (row: unknown) => { inserts.push({ table, row }); return chain; };
    chain.single = async () => ({ data: singles[table], error: null });
    return chain;
  });
  return { rpc: vi.fn(), from, inserts };
});
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: sb.rpc, from: sb.from } }));

import { IncomingSettleError, SETTLE_INCOMING_ERRORS, isStaleIncoming, settleIncomingPayment, undoIncomingSettlement } from '@/lib/api/incoming-payments';
import { UNDO_ERRORS } from '@/lib/api/payments';
import { isSettleable } from '@/lib/online-payments';

const SETTLED = {
  payment_id: 'PAI-0044', client_code: 'KB', invoice_status: 'paid', balance: '0', invoice_id: 'INV-44',
  amount: '450000', date: '2026-12-06', method: 'pispi', ref: 'Paygate pg_1',
};
const OPTS = { incomingId: 'in-1', invoiceId: 'INV-44', clientName: 'KOSSI BTP', recordedBy: 'Awa' };
const UNDONE = { invoice_id: 'INV-44', invoice_status: 'pending', balance: '450000', amount: '450000', date: '2026-12-06' };

beforeEach(() => {
  sb.rpc.mockReset();
  sb.inserts.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

const entry = () => sb.inserts.find(i => i.table === 'journal_entries')?.row;
const lines = () => sb.inserts.find(i => i.table === 'entry_lines')?.row;

describe('settleIncomingPayment', () => {
  it('settles it through the database, then writes the payment entry on the day it was received', async () => {
    sb.rpc.mockResolvedValue({ data: SETTLED, error: null });
    const r = await settleIncomingPayment('org', OPTS);
    expect(sb.rpc).toHaveBeenCalledWith('settle_incoming_payment', { p_org_id: 'org', p_incoming_id: 'in-1', p_invoice_id: 'INV-44' });
    expect(r).toEqual({
      payment: { id: 'PAI-0044', date: '2026-12-06', client: 'KB', inv: 'INV-44', method: 'pispi', ref: 'Paygate pg_1', amount: 450_000,
        status: 'completed', source: 'online', createdByName: 'Awa' },
      invoiceStatus: 'paid', balance: 0, accountingOk: true,
    });
    expect(entry()).toMatchObject({ org_id: 'org', journal_id: 'J-BQ', date: '2026-12-06', piece: 'REG-INV-44' });
    expect(lines()).toEqual([
      { entry_id: 'E-1', account_num: '521', debit: 450_000, credit: 0 },
      { entry_id: 'E-1', account_num: '411', debit: 0, credit: 450_000 },
    ]);
  });

  it('keeps the payment when its entry fails, and says so', async () => {
    sb.rpc.mockResolvedValue({ data: { ...SETTLED, invoice_status: 'pending', balance: '50000' }, error: null });
    sb.from.mockImplementationOnce(() => { throw new Error('période clôturée'); });
    const r = await settleIncomingPayment('org', OPTS);
    expect(r).toMatchObject({ invoiceStatus: 'pending', balance: 50_000, accountingOk: false });
    expect(console.error).toHaveBeenCalled();
  });

  it.each(Object.entries(SETTLE_INCOMING_ERRORS))('says why it refuses (%s) and writes no entry', async (hint, message) => {
    sb.rpc.mockResolvedValue({ data: null, error: { message: 'raw', hint } });
    await expect(settleIncomingPayment('org', OPTS)).rejects.toThrow(message);
    expect(sb.inserts).toEqual([]);
  });

  it('keeps the hint of a refusal, and tells which ones mean the row on screen is out of date', async () => {
    const refusal = async (hint: string) => {
      sb.rpc.mockResolvedValue({ data: null, error: { message: 'raw', hint } });
      return settleIncomingPayment('org', OPTS).catch((e: unknown) => e);
    };
    const taken = await refusal('already_matched');
    expect(taken).toBeInstanceOf(IncomingSettleError);
    expect(taken).toMatchObject({ hint: 'already_matched', message: 'Ce paiement vient d’être rapproché.' });
    for (const hint of ['already_matched', 'incoming_not_found', 'not_settleable', 'other_owner']) expect(isStaleIncoming(await refusal(hint))).toBe(true);
    for (const hint of ['exceeds_balance', 'invoice_not_open', 'invoice_not_found', 'not_allowed']) expect(isStaleIncoming(await refusal(hint))).toBe(false);
    expect(isStaleIncoming(new Error('Ce paiement vient d’être rapproché.'))).toBe(false);
    expect(SETTLE_INCOMING_ERRORS.other_owner).toBe('Ce paiement concerne la facture d’un collègue.');
  });

  it('passes an unknown error through', async () => {
    sb.rpc.mockResolvedValue({ data: null, error: { message: 'connexion perdue', hint: '' } });
    await expect(settleIncomingPayment('org', OPTS)).rejects.toThrow('connexion perdue');
  });
});

describe('undoIncomingSettlement', () => {
  it('undoes it, then reverses the entry on the date and amount of the deleted payment', async () => {
    sb.rpc.mockResolvedValue({ data: UNDONE, error: null });
    const r = await undoIncomingSettlement('org', { incomingId: 'in-1', invoiceId: 'INV-44', clientName: 'KOSSI BTP', entryPosted: true });
    expect(sb.rpc).toHaveBeenCalledWith('undo_incoming_settlement', { p_org_id: 'org', p_incoming_id: 'in-1' });
    expect(r).toEqual({ invoiceStatus: 'pending', balance: 450_000, accountingOk: true });
    expect(entry()).toMatchObject({ piece: 'ANN-REG-INV-44', date: '2026-12-06' });
    expect(lines()).toEqual([
      { entry_id: 'E-1', account_num: '521', debit: 0, credit: 450_000 },
      { entry_id: 'E-1', account_num: '411', debit: 450_000, credit: 0 },
    ]);
  });

  it('reverses nothing when no entry was written', async () => {
    sb.rpc.mockResolvedValue({ data: UNDONE, error: null });
    await undoIncomingSettlement('org', { incomingId: 'in-1', invoiceId: 'INV-44', clientName: 'K', entryPosted: false });
    expect(sb.inserts).toEqual([]);
  });

  it('still reports the undo when the counter-entry fails', async () => {
    sb.rpc.mockResolvedValue({ data: UNDONE, error: null });
    sb.from.mockImplementationOnce(() => { throw new Error('journal BQ introuvable'); });
    const r = await undoIncomingSettlement('org', { incomingId: 'in-1', invoiceId: 'INV-44', clientName: 'K', entryPosted: true });
    expect(r.accountingOk).toBe(false);
  });

  it.each(Object.entries(UNDO_ERRORS))('says why it refuses (%s)', async (hint, message) => {
    sb.rpc.mockResolvedValue({ data: null, error: { message: 'raw', hint } });
    await expect(undoIncomingSettlement('org', { incomingId: 'in-1', invoiceId: 'INV-44', clientName: 'K', entryPosted: true })).rejects.toThrow(message);
    expect(sb.inserts).toEqual([]);
  });
});

describe('isSettleable', () => {
  const p = { source: 'paygate', status: 'to_check', externalRef: 'pg_1', payoutStatus: 'pending', amount: 1000 };
  it('settles a Paygate payment still to check, not a mismatch, a statement line or a matched one', () => {
    expect(isSettleable(p)).toBe(true);
    expect(isSettleable({ ...p, externalRef: 'pg_1:mismatch', payoutStatus: 'none' })).toBe(false);
    expect(isSettleable({ ...p, source: 'statement' })).toBe(false);
    expect(isSettleable({ ...p, status: 'matched' })).toBe(false);
    expect(isSettleable({ ...p, amount: 0 })).toBe(false);
  });
});

describe('demo mode', () => {
  it('lists the demo payments, settles one and puts it back, without the database', async () => {
    vi.stubEnv('VITE_MOCK_AUTH', 'true');
    vi.resetModules();
    const api = await import('@/lib/api/incoming-payments');
    api.resetMockIncoming();
    const before = await api.fetchIncomingPayments('org');
    const row = before.find(r => r.invoiceId === null)!;
    expect(row).toMatchObject({ status: 'to_check', detail: 'Facture introuvable' });

    const r = await api.settleIncomingPayment('org', { incomingId: row.id, invoiceId: 'INV-0041', clientName: 'TK', balanceBefore: 60_000 });
    expect(r).toMatchObject({ invoiceStatus: 'pending', balance: 15_000, accountingOk: true,
      payment: { inv: 'INV-0041', amount: 45_000, method: 'pispi', source: 'online', date: row.receivedAt.slice(0, 10) } });
    expect((await api.fetchIncomingPayments('org')).find(x => x.id === row.id)).toMatchObject({ status: 'matched', invoiceId: 'INV-0041', detail: null });
    const again = await api.settleIncomingPayment('org', { incomingId: row.id, invoiceId: 'INV-0041', clientName: 'TK' }).catch((e: unknown) => e);
    expect(again).toMatchObject({ hint: 'already_matched', message: api.SETTLE_INCOMING_ERRORS.already_matched });
    expect(api.isStaleIncoming(again)).toBe(true);

    const u = await api.undoIncomingSettlement('org', { incomingId: row.id, invoiceId: 'INV-0041', clientName: 'TK', entryPosted: true, balanceBefore: 60_000 });
    expect(u).toEqual({ invoiceStatus: 'pending', balance: 60_000, accountingOk: true });
    expect((await api.fetchIncomingPayments('org')).find(x => x.id === row.id)).toMatchObject({ status: 'to_check', invoiceId: null, detail: 'Facture introuvable', paymentId: null });
    expect(sb.rpc).not.toHaveBeenCalled();
    expect(sb.inserts).toEqual([]);
  });

  it('keeps the demo payment tied to INV-0041 above what that invoice has left, as its detail says', async () => {
    vi.stubEnv('VITE_MOCK_AUTH', 'true');
    vi.resetModules();
    const api = await import('@/lib/api/incoming-payments');
    const { INITIAL_INVOICES, INITIAL_PAYMENTS } = await import('@/data');
    const { invoiceBalance } = await import('@/lib/invoice-status');
    api.resetMockIncoming();
    const row = (await api.fetchIncomingPayments('org')).find(r => r.invoiceId === 'INV-0041')!;
    expect(row.detail).toBe('Montant supérieur au solde de la facture');
    const inv = INITIAL_INVOICES.find(i => i.id === 'INV-0041')!;
    expect(row.amount).toBeGreaterThan(invoiceBalance(inv, INITIAL_PAYMENTS).balance);
  });

  it('refuses more than what is left to pay', async () => {
    vi.stubEnv('VITE_MOCK_AUTH', 'true');
    vi.resetModules();
    const api = await import('@/lib/api/incoming-payments');
    api.resetMockIncoming();
    const [row] = await api.fetchIncomingPayments('org');
    await expect(api.settleIncomingPayment('org', { incomingId: row.id, invoiceId: 'INV-0041', clientName: 'TK', balanceBefore: 1 }))
      .rejects.toThrow(api.SETTLE_INCOMING_ERRORS.exceeds_balance);
  });
});
