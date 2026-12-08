import { describe, expect, it } from 'vitest';
import type { ClientRecord, Payment, Quote } from '@/lib/schemas';
import type { InvoiceRow } from '@/lib/sales-tables';
import { clientDocuments, clientRows, monthsBefore, sixMonthsBefore } from '@/lib/client-table';

const client = (code: string): ClientRecord => ({
  code, av: 'av-a', name: code, contact: '', email: '', phone: '', city: '', invoices: 0, billed: 0, balance: 0, status: 'active',
});
const row = (id: string, cl: string, status: InvoiceRow['status'], amount: number, paid: number, balance: number, issued = '2026-03-01'): InvoiceRow =>
  ({ id, client: cl, status, amount, paid, balance, issued, due: '2026-04-01', subject: '', discountPct: 0 });

describe('clientRows', () => {
  it('sums each client’s issued invoices with real balances', () => {
    const [kb, sh] = clientRows([client('KB'), client('SH')], [
      row('a', 'KB', 'pending', 100, 40, 60),
      row('b', 'KB', 'overdue', 50, 0, 50),
      row('c', 'KB', 'paid', 30, 0, 0, '2025-12-20'),
      row('d', 'KB', 'draft', 999, 0, 0),
    ], 2026);
    expect(kb).toMatchObject({ invoices: 3, invoicedYear: 150, invoicedAll: 180, paid: 70, balance: 110, late: true });
    expect(sh).toMatchObject({ invoices: 0, invoicedYear: 0, balance: 0, late: false });
  });
  it('is not late when the overdue invoice is settled', () => {
    const [kb] = clientRows([client('KB')], [row('a', 'KB', 'overdue', 50, 50, 0)], 2026);
    expect(kb.late).toBe(false);
  });
  it('sums the late balance and counts the open invoices still due', () => {
    const [kb] = clientRows([client('KB')], [
      row('a', 'KB', 'overdue', 100, 40, 60), row('b', 'KB', 'overdue', 50, 0, 50), row('c', 'KB', 'overdue', 20, 20, 0),
      row('d', 'KB', 'pending', 30, 0, 30), row('e', 'KB', 'pending', 10, 10, 0), row('f', 'KB', 'paid', 10, 10, 0),
    ], 2026);
    expect(kb).toMatchObject({ lateBalance: 110, openInvoices: 3, late: true, avgDaysToPay: null });
  });
  it('averages the days to pay over the last 6 months when given the payments', () => {
    const pay = (inv: string, date: string, status: Payment['status'] = 'completed'): Payment =>
      ({ id: inv + date, date, client: '', inv, method: 'momo', ref: '', amount: 1, status, source: 'manual' });
    const rows = [
      row('a', 'KB', 'paid', 10, 10, 0, '2026-10-01'), row('b', 'KB', 'paid', 10, 10, 0, '2026-11-01'),
      row('c', 'KB', 'paid', 10, 10, 0, '2026-01-01'), row('d', 'SH', 'paid', 10, 10, 0, '2026-11-01'),
    ];
    const payments = [pay('a', '2026-10-11'), pay('b', '2026-11-21'), pay('c', '2026-03-01'), pay('d', '2026-11-05', 'pending')];
    const [kb, sh, zz] = clientRows([client('KB'), client('SH'), client('ZZ')], rows, 2026, payments, '2026-12-07');
    expect(kb.avgDaysToPay).toBe(15); // c was settled more than 6 months ago
    expect(sh.avgDaysToPay).toBeNull();
    expect(zz).toMatchObject({ invoices: 0, avgDaysToPay: null });
  });
  it('averages over the last 12 months when asked (Contacts: « Paie en » of the ClientPayments board)', () => {
    const pay = (inv: string, date: string): Payment =>
      ({ id: inv + date, date, client: '', inv, method: 'momo', ref: '', amount: 1, status: 'completed', source: 'manual' });
    const rows = [row('a', 'KB', 'paid', 10, 10, 0, '2026-10-01'), row('c', 'KB', 'paid', 10, 10, 0, '2026-01-01'), row('e', 'KB', 'paid', 10, 10, 0, '2025-06-01')];
    const payments = [pay('a', '2026-10-11'), pay('c', '2026-03-01'), pay('e', '2025-07-01')];
    const [kb] = clientRows([client('KB')], rows, 2026, payments, '2026-12-07', 12);
    // a: 10 days, c: 59 days; e was settled more than 12 months ago
    expect(kb.avgDaysToPay).toBe(34.5);
  });
});

describe('clientRows, lot 3 figures', () => {
  it('compares the year with the year before up to the same day', () => {
    const [kb] = clientRows([client('KB')], [
      row('a', 'KB', 'paid', 100, 100, 0, '2026-02-01'),
      row('b', 'KB', 'pending', 50, 20, 30, '2026-11-01'),
      row('c', 'KB', 'paid', 40, 40, 0, '2025-12-01'),
      row('d', 'KB', 'paid', 60, 60, 0, '2025-12-20'), // after the 7 December: left out
      row('e', 'KB', 'paid', 70, 70, 0, '2024-05-01'),
    ], 2026, undefined, '2026-12-07');
    expect(kb).toMatchObject({ invoicedYear: 150, paidYear: 120, invoicedPrevYear: 40 });
    // Looking at a past year, the year before counts whole
    const [past] = clientRows([client('KB')], [row('d', 'KB', 'paid', 60, 60, 0, '2024-12-20')], 2025, undefined, '2026-12-07');
    expect(past.invoicedPrevYear).toBe(60);
  });
  it('finds the late invoice due first and the last invoice issued', () => {
    const inv = (id: string, status: InvoiceRow['status'], balance: number, issued: string, due: string, number?: string): InvoiceRow =>
      ({ ...row(id, 'KB', status, 100, 100 - balance, balance, issued), due, number });
    const [kb, sh] = clientRows([client('KB'), client('SH')], [
      inv('a', 'overdue', 100, '2026-09-01', '2026-10-01', 'FAC-2026-0010'),
      inv('b', 'overdue', 50, '2026-08-01', '2026-09-01', 'FAC-2026-0008'),
      inv('c', 'overdue', 0, '2026-07-01', '2026-08-01'),
      inv('d', 'pending', 100, '2026-11-28', '2026-12-28', 'FAC-2026-0142'),
      inv('e', 'draft', 0, '2026-12-05', '2027-01-05'),
    ], 2026);
    expect(kb).toMatchObject({ lateInvoices: 2, oldestLate: { id: 'b' }, lastInvoice: { id: 'd', ref: 'FAC-2026-0142', issued: '2026-11-28' } });
    expect(sh).toMatchObject({ lateInvoices: 0, oldestLate: null, lastInvoice: null });
  });
});

describe('monthsBefore', () => {
  it('goes back n calendar months, clamped to a shorter month', () => {
    expect(monthsBefore('2026-12-07', 12)).toBe('2025-12-07');
    expect(monthsBefore('2028-02-29', 12)).toBe('2027-02-28');
    expect(monthsBefore('2026-03-15', 6)).toBe(sixMonthsBefore('2026-03-15'));
  });
});

describe('sixMonthsBefore', () => {
  it('goes back six calendar months, clamped to a shorter month', () => {
    expect(sixMonthsBefore('2026-12-07')).toBe('2026-06-07');
    expect(sixMonthsBefore('2026-03-15')).toBe('2025-09-15');
    expect(sixMonthsBefore('2026-08-31')).toBe('2026-02-28');
  });
});

describe('clientDocuments', () => {
  it('keeps the client’s newest documents', () => {
    const inv = [row('a', 'KB', 'paid', 1, 0, 0, '2026-01-01'), row('b', 'KB', 'paid', 1, 0, 0, '2026-05-01'), row('c', 'SH', 'paid', 1, 0, 0)];
    const quotes = [{ client: 'KB', issued: '2026-02-01' }] as Quote[];
    const d = clientDocuments('KB', inv, quotes, 1);
    expect(d.invoices.map(i => i.id)).toEqual(['b']);
    expect([d.invoiceCount, d.quoteCount]).toEqual([2, 1]);
  });
});
