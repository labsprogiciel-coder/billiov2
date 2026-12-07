// How long clients take to pay: days from an invoice's issue to its settlement,
// the date of the last completed payment of a paid invoice. Shared by the
// dashboards and the client list, so the figure means the same everywhere.

import type { Invoice, Payment } from '@/lib/schemas';

const DAY = 86_400_000;

export interface DelayOptions {
  /** Only this client's invoices. */
  client?: string;
  /** Only invoices settled on or after this day (YYYY-MM-DD). */
  from?: string;
  /** Only invoices settled on or before this day (YYYY-MM-DD). */
  to?: string;
}

export interface SettlementDelay { invoice: Pick<Invoice, 'id' | 'client' | 'issued'>; settled: string; days: number }

/** Each paid invoice's settlement day and delay in whole days. */
export function settlementDelays<I extends Pick<Invoice, 'id' | 'client' | 'issued' | 'status'>>(
  invoices: I[], payments: Pick<Payment, 'inv' | 'date' | 'status'>[], opts: DelayOptions = {},
): (SettlementDelay & { invoice: I })[] {
  // Latest completed payment per invoice, indexed once
  const last = new Map<string, string>();
  for (const p of payments) {
    if (p.status !== 'completed') continue;
    const seen = last.get(p.inv);
    if (seen === undefined || p.date > seen) last.set(p.inv, p.date);
  }
  const out: (SettlementDelay & { invoice: I })[] = [];
  for (const inv of invoices) {
    if (inv.status !== 'paid') continue;
    if (opts.client !== undefined && inv.client !== opts.client) continue;
    const settled = last.get(inv.id);
    if (!settled) continue;
    if (opts.from && settled < opts.from) continue;
    if (opts.to && settled > opts.to) continue;
    const days = Math.round((Date.parse(settled + 'T00:00:00Z') - Date.parse(inv.issued + 'T00:00:00Z')) / DAY);
    if (Number.isFinite(days) && days >= 0) out.push({ invoice: inv, settled, days });
  }
  return out;
}

/** Average of whole-day delays, to one decimal; null when there are none. */
export function averageDays(days: number[]): number | null {
  return days.length ? Math.round((days.reduce((s, x) => s + x, 0) / days.length) * 10) / 10 : null;
}

/** Average days from issue to settlement of paid invoices, and how many were counted. */
export function averagePaymentDelay(
  invoices: Pick<Invoice, 'id' | 'client' | 'issued' | 'status'>[],
  payments: Pick<Payment, 'inv' | 'date' | 'status'>[],
  opts: DelayOptions = {},
): { avgDays: number | null; count: number } {
  const days = settlementDelays(invoices, payments, opts).map(d => d.days);
  return { avgDays: averageDays(days), count: days.length };
}
