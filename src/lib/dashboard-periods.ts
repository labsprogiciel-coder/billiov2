// The ERP dashboard (PRO-164): figures over a chosen period (month, quarter or
// year, to date), cash collected per month or quarter, and the invoices to
// chase. Computed like src/lib/dashboard-metrics.ts, over a date range.

import type { CreditNote, Invoice, Payment } from '@/lib/schemas';
import { daysOverdue, invoiceBalance, todayISO } from '@/lib/invoice-status';
import { averagePaymentDelay } from '@/lib/payment-delay';

export type Period = 'month' | 'quarter' | 'year';

export interface Range { start: string; end: string }

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d = 1) => new Date(Date.UTC(y, m, d));

/** The period containing `today`, to date, and the same span of the period before. */
export function periodRanges(period: Period, today: string): { current: Range; previous: Range } {
  const [y, m] = today.split('-').map(Number);
  const startMonth = period === 'month' ? m - 1 : period === 'quarter' ? Math.floor((m - 1) / 3) * 3 : 0;
  const months = period === 'month' ? 1 : period === 'quarter' ? 3 : 12;
  const start = utc(y, startMonth);
  const prevStart = utc(y, startMonth - months);
  // Same elapsed days into the previous period (clamped to its end)
  const elapsed = Math.round((Date.parse(today + 'T00:00:00Z') - start.getTime()) / 86_400_000);
  const prevEndCap = new Date(start.getTime() - 86_400_000);
  const prevEnd = new Date(Math.min(prevStart.getTime() + elapsed * 86_400_000, prevEndCap.getTime()));
  return { current: { start: iso(start), end: today }, previous: { start: iso(prevStart), end: iso(prevEnd) } };
}

const within = (day: string, r: Range) => day >= r.start && day <= r.end;

/** The same day one year before (29 February becomes the 28th). */
export function yearBefore(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return iso(utc(y - 1, m - 1, Math.min(d, last)));
}

/** A range moved one year back, day for day (« à la même date »). */
export const rangeYearBefore = (r: Range): Range => ({ start: yearBefore(r.start), end: yearBefore(r.end) });

export interface PeriodFigures {
  invoiced: number;
  /** Change on the same span of the previous period, in %; null when it had none. */
  changePct: number | null;
  /** Still due on open invoices today (not tied to the period). */
  outstanding: number;
  /** Late invoices with something still due. */
  overdueCount: number;
  /** Completed payments received in the period. */
  collected: number;
  /**
   * Collected as a share of invoiced in the period; null when nothing was invoiced, or when more
   * was collected than invoiced (payments on older invoices): a share above 100 % reads as wrong.
   */
  collectedPct: number | null;
  /** Average days from issue to settlement, for invoices settled in the period. */
  avgDaysToPay: number | null;
  settledCount: number;
  /** Still due on late invoices today. */
  overdueAmount: number;
  /** The same figures over the previous period, to the same date. */
  previous: { invoiced: number; avgDaysToPay: number | null };
  /** Collected over the same dates one year before (« à la même date »). */
  collectedYearBefore: number;
  ranges: { current: Range; previous: Range; yearBefore: Range };
}

export function periodFigures(
  invoices: Invoice[], payments: Payment[], creditNotes: Pick<CreditNote, 'invoiceId' | 'amount'>[],
  period: Period, today: string = todayISO(),
): PeriodFigures {
  const { current, previous } = periodRanges(period, today);
  const issued = invoices.filter(i => i.status !== 'draft');
  const sumIn = (r: Range) => issued.filter(i => within(i.issued, r)).reduce((s, i) => s + i.amount, 0);
  const invoiced = sumIn(current);
  const before = sumIn(previous);
  const open = invoices.filter(i => i.status === 'pending' || i.status === 'overdue');
  const done = payments.filter(p => p.status === 'completed');
  const collected = done.filter(p => within(p.date, current)).reduce((s, p) => s + p.amount, 0);

  const delay = averagePaymentDelay(invoices, done, { from: current.start, to: current.end });
  const prevDelay = averagePaymentDelay(invoices, done, { from: previous.start, to: previous.end });
  const lastYear = rangeYearBefore(current);
  const late = open.filter(i => i.status === 'overdue').map(i => invoiceBalance(i, payments, creditNotes).balance).filter(b => b > 0);
  return {
    invoiced,
    changePct: before > 0 ? Math.round(((invoiced - before) / before) * 100) : null,
    outstanding: open.reduce((s, i) => s + invoiceBalance(i, payments, creditNotes).balance, 0),
    overdueCount: late.length,
    overdueAmount: late.reduce((s, b) => s + b, 0),
    collected,
    // Payments on older invoices can exceed what the period invoiced: no share then (as on the invoice list)
    collectedPct: invoiced > 0 && collected <= invoiced ? Math.round((collected / invoiced) * 100) : null,
    avgDaysToPay: delay.avgDays,
    settledCount: delay.count,
    previous: { invoiced: before, avgDaysToPay: prevDelay.avgDays },
    collectedYearBefore: done.filter(p => within(p.date, lastYear)).reduce((s, p) => s + p.amount, 0),
    ranges: { current, previous, yearBefore: lastYear },
  };
}

export interface CashBar {
  key: string;
  /** Short label under the bar, e.g. « Déc » or « T4 26 ». */
  label: string;
  /** The same label one year before, e.g. « Déc 2025 » or « T4 2025 ». */
  previousLabel: string;
  amount: number;
  /** Collected over the same months one year before; for the current bar, to the same date. */
  previous: number;
  current: boolean;
  year: number;
}

const MONTHS = ['Janv', 'Févr', 'Mars', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sept', 'Oct', 'Nov', 'Déc'];

/**
 * Cash collected per month (6 months for « Mois », 12 for « Année ») or per
 * quarter (4 for « Trimestre »), ending with the current one, each with the
 * same months one year before (the current one only up to the same date).
 */
export function cashSeries(payments: Payment[], period: Period, today: string = todayISO()): CashBar[] {
  const [y, m] = today.split('-').map(Number);
  const done = payments.filter(p => p.status === 'completed');
  const sum = (r: Range) => done.filter(p => within(p.date, r)).reduce((s, p) => s + p.amount, 0);
  const bars: CashBar[] = [];
  const step = period === 'quarter' ? 3 : 1;
  const n = period === 'quarter' ? 4 : period === 'year' ? 12 : 6;
  const first = period === 'quarter' ? Math.floor((m - 1) / 3) * 3 : m - 1;
  for (let k = n - 1; k >= 0; k--) {
    const start = utc(y, first - k * step), end = utc(y, first - k * step + step, 0);
    const current = k === 0;
    // The current bar runs to today: compare it with last year to the same date
    const r = { start: iso(start), end: current ? today : iso(end) };
    const by = start.getUTCFullYear(), mo = start.getUTCMonth();
    const label = period === 'quarter' ? `T${Math.floor(mo / 3) + 1}` : MONTHS[mo];
    bars.push({
      key: period === 'quarter' ? `${by}-T${Math.floor(mo / 3) + 1}` : iso(start).slice(0, 7),
      label: period === 'quarter' ? `${label} ${String(by).slice(2)}` : label,
      previousLabel: `${label} ${by - 1}`,
      amount: sum(r),
      previous: sum(rangeYearBefore(r)),
      current,
      year: by,
    });
  }
  return bars;
}

export interface ChaseItem { invoice: Invoice; balance: number; daysLate: number }

/** Late invoices with something still due, oldest due date first. */
export function invoicesToChase(
  invoices: Invoice[], payments: Payment[], creditNotes: Pick<CreditNote, 'invoiceId' | 'amount'>[], today: string = todayISO(),
): ChaseItem[] {
  return invoices
    .filter(i => i.status === 'overdue')
    .map(i => ({ invoice: i, balance: invoiceBalance(i, payments, creditNotes).balance, daysLate: daysOverdue(i.due, today) }))
    .filter(c => c.balance > 0)
    .sort((a, b) => a.invoice.due.localeCompare(b.invoice.due));
}
