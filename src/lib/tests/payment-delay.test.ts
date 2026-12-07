import { describe, expect, it } from 'vitest';
import type { Invoice, Payment } from '@/lib/schemas';
import { averageDays, averagePaymentDelay, settlementDelays } from '@/lib/payment-delay';

const inv = (id: string, client: string, issued: string, status: Invoice['status'] = 'paid'): Invoice =>
  ({ id, subject: '', client, issued, due: '2026-12-31', amount: 100, status, discountPct: 0 });
const pay = (invId: string, date: string, status: Payment['status'] = 'completed'): Payment =>
  ({ id: `${invId}-${date}`, date, client: '', inv: invId, method: 'momo', ref: '', amount: 50, status, source: 'manual' });

describe('averagePaymentDelay', () => {
  const invoices = [
    inv('a', 'KB', '2026-10-01'), inv('b', 'KB', '2026-11-01'), inv('c', 'SH', '2026-09-01'),
    inv('p', 'KB', '2026-10-01', 'pending'), inv('n', 'SH', '2026-10-01'),
  ];
  const payments = [
    pay('a', '2026-10-05'), pay('a', '2026-10-11'), pay('a', '2026-10-30', 'pending'), // settled the 11th: 10 days
    pay('b', '2026-11-21'), // 20 days
    pay('c', '2026-11-30'), // 90 days
    pay('p', '2026-10-02'), // not paid: left out
  ];

  it('settles on the last completed payment of each paid invoice', () => {
    expect(averagePaymentDelay(invoices, payments)).toEqual({ avgDays: 40, count: 3 });
    expect(settlementDelays(invoices, payments).map(d => [d.invoice.id, d.settled, d.days]))
      .toEqual([['a', '2026-10-11', 10], ['b', '2026-11-21', 20], ['c', '2026-11-30', 90]]);
  });
  it('filters by client and by settlement day, bounds included', () => {
    expect(averagePaymentDelay(invoices, payments, { client: 'KB' })).toEqual({ avgDays: 15, count: 2 });
    expect(averagePaymentDelay(invoices, payments, { from: '2026-11-21', to: '2026-11-29' })).toEqual({ avgDays: 20, count: 1 });
    expect(averagePaymentDelay(invoices, payments, { client: 'SH', to: '2026-11-01' })).toEqual({ avgDays: null, count: 0 });
  });
  it('skips a payment dated before the invoice', () => {
    expect(averagePaymentDelay([inv('a', 'KB', '2026-10-10')], [pay('a', '2026-10-01')])).toEqual({ avgDays: null, count: 0 });
  });
  it('rounds the average to one decimal', () => {
    expect(averageDays([1, 2, 2])).toBe(1.7);
    expect(averageDays([])).toBeNull();
  });
});
