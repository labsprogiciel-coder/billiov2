import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// « Annuler » a payment just recorded (undoInvoicePayment): the call to undo_invoice_payment, its refusals in
// French, and the counter-entry that reverses the payment's journal entry (reverseInvoicePaymentEntry).

const sb = vi.hoisted(() => {
  const inserts: Array<{ table: string; row: unknown }> = [];
  const singles: Record<string, unknown> = {
    journals:        { id: 'J-BQ' },
    fiscal_periods:  { id: 'FP-12', status: 'open' },
    journal_entries: { id: 'E-1' },
  };
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'update', 'delete']) chain[m] = () => chain;
    chain.insert = (row: unknown) => { inserts.push({ table, row }); return chain; };
    chain.single = async () => ({ data: singles[table], error: null });
    return chain;
  });
  return { rpc: vi.fn(), from, inserts };
});
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: sb.rpc, from: sb.from } }));

import { UNDO_ERRORS, undoInvoicePayment } from '@/lib/api/payments';
import { reverseInvoicePaymentEntry } from '@/lib/api/accounting';

const OPTS = { paymentId: 'PAI-0042', invoiceId: 'INV-7', clientName: 'Kaboré SARL', entryPosted: true, amount: 100_000 };
const DELETED = { invoice_id: 'INV-7', invoice_status: 'pending', balance: '100000', amount: '100000', date: '2026-11-28' };

beforeEach(() => {
  sb.rpc.mockReset();
  sb.inserts.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

function linesOf(): Array<{ account_num: string; debit: number; credit: number }> {
  return sb.inserts.find(i => i.table === 'entry_lines')?.row as Array<{ account_num: string; debit: number; credit: number }>;
}

describe('reverseInvoicePaymentEntry', () => {
  it('posts the payment entry with debit and credit swapped, under its own piece', async () => {
    await reverseInvoicePaymentEntry('org', { invoiceId: 'INV-7', total: 100_000, date: '2026-12-07', clientName: 'Kaboré SARL',
      tvaRetenue: 5_000, serviceWithholding: 2_000 });
    const entry = sb.inserts.find(i => i.table === 'journal_entries')?.row;
    expect(entry).toMatchObject({ org_id: 'org', journal_id: 'J-BQ', period_id: 'FP-12', date: '2026-12-07',
      piece: 'ANN-REG-INV-7', label: 'Annulation règlement — Kaboré SARL (INV-7)' });
    expect(linesOf()).toEqual([
      { entry_id: 'E-1', account_num: '521',  debit: 0,       credit: 93_000 },
      { entry_id: 'E-1', account_num: '4449', debit: 0,       credit: 5_000 },
      { entry_id: 'E-1', account_num: '4091', debit: 0,       credit: 2_000 },
      { entry_id: 'E-1', account_num: '411',  debit: 100_000, credit: 0 },
    ]);
  });

  it('leaves out the withholding lines when there are none', async () => {
    await reverseInvoicePaymentEntry('org', { invoiceId: 'INV-7', total: 100_000, date: '2026-12-07', clientName: 'K' });
    expect(linesOf().map(l => l.account_num)).toEqual(['521', '411']);
  });
});

describe('undoInvoicePayment', () => {
  it('undoes the payment, then reverses its entry on the date and amount of the deleted payment', async () => {
    sb.rpc.mockResolvedValue({ data: DELETED, error: null });
    const r = await undoInvoicePayment('org', { ...OPTS, amount: 1, tvaRetenue: 0 });
    expect(sb.rpc).toHaveBeenCalledWith('undo_invoice_payment', { p_org_id: 'org', p_payment_id: 'PAI-0042' });
    expect(r).toEqual({ invoiceStatus: 'pending', balance: 100_000, accountingOk: true });
    expect(sb.inserts.find(i => i.table === 'journal_entries')?.row).toMatchObject({ piece: 'ANN-REG-INV-7', date: '2026-11-28' });
    expect(linesOf()).toEqual([
      { entry_id: 'E-1', account_num: '521', debit: 0,       credit: 100_000 },
      { entry_id: 'E-1', account_num: '411', debit: 100_000, credit: 0 },
    ]);
  });

  it('reverses nothing when the payment\'s entry was never written', async () => {
    sb.rpc.mockResolvedValue({ data: DELETED, error: null });
    const r = await undoInvoicePayment('org', { ...OPTS, entryPosted: false });
    expect(r).toEqual({ invoiceStatus: 'pending', balance: 100_000, accountingOk: true });
    expect(sb.inserts).toEqual([]);
  });

  it.each(Object.entries(UNDO_ERRORS))('says why it refuses (%s) and touches no entry', async (hint, message) => {
    sb.rpc.mockResolvedValue({ data: null, error: { message: 'raw', hint } });
    await expect(undoInvoicePayment('org', OPTS)).rejects.toThrow(message);
    expect(sb.inserts).toEqual([]);
  });

  it('passes an unknown error through', async () => {
    sb.rpc.mockResolvedValue({ data: null, error: { message: 'connexion perdue', hint: '' } });
    await expect(undoInvoicePayment('org', OPTS)).rejects.toThrow('connexion perdue');
  });

  it('still reports the undo when the counter-entry fails', async () => {
    sb.rpc.mockResolvedValue({ data: DELETED, error: null });
    sb.from.mockImplementationOnce(() => { throw new Error('journal BQ introuvable'); });
    const r = await undoInvoicePayment('org', OPTS);
    expect(r).toEqual({ invoiceStatus: 'pending', balance: 100_000, accountingOk: false });
    expect(console.error).toHaveBeenCalled();
  });

  it('works in demo mode without the database', async () => {
    vi.stubEnv('VITE_MOCK_AUTH', 'true');
    vi.resetModules();
    const { undoInvoicePayment: undoMock } = await import('@/lib/api/payments');
    const r = await undoMock('org', OPTS);
    expect(r).toEqual({ invoiceStatus: 'pending', balance: 100_000, accountingOk: true });
    expect(sb.rpc).not.toHaveBeenCalled();
    expect(sb.inserts).toEqual([]);
  });
});
