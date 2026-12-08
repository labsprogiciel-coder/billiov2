// The « Paiements » block of a client's record (lot 2): how the client pays,
// not only how much it owes. Three figures with their context line (received
// this year against the same date last year, still to collect with what is
// late, average days to pay against the payment terms) and the last 6 months
// as stacked bars (paid, waiting, late) with each month's invoices.
// Kept free of React so it can be tested.

import { fmt } from '@/data';
import { deltaPct, deltaPill, type DeltaTone } from '@/lib/compare';
import { periodRanges } from '@/lib/dashboard-periods';
import { daysOverdue, todayISO } from '@/lib/invoice-status';
import { invoiceRef } from '@/lib/invoice-number';
import { settlementDelays } from '@/lib/payment-delay';
import type { InvoiceRow } from '@/lib/sales-tables';
import type { Payment } from '@/lib/schemas';

const NBSP = ' ';
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const SHORT = ['Janv', 'Févr', 'Mars', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sept', 'Oct', 'Nov', 'Déc'];

/** « 0,6 M » from 100 000 up (one decimal), « 45 000 » below: short enough for a bar's tooltip. */
export function millions(n: number): string {
  if (Math.abs(n) < 100_000) return fmt(Math.round(n));
  return `${(n / 1_000_000).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${NBSP}M`;
}

const days = (n: number) => `${n}${NBSP}j`;

export interface PaymentFigure {
  label: string;
  value: string;
  /** The value in red (something is late). */
  late?: boolean;
  /** Small pill before the grey line: « +12 % ». */
  delta?: { text: string; tone: DeltaTone };
  /** The grey (or red) line under the value, one line. */
  note: string;
  noteLate?: boolean;
}

export type BarState = 'paid' | 'waiting' | 'late';

export interface BarInvoice {
  id: string;
  ref: string;
  amount: string;
  state: BarState;
  /** « payée 21 j », « due 15/12 », « retard 6 j » */
  text: string;
}

export interface MonthBar {
  /** « 2026-11 » */
  key: string;
  /** « Nov » under the bar */
  short: string;
  /** « Novembre » in the tooltip */
  long: string;
  total: number;
  paid: number;
  waiting: number;
  late: number;
  invoices: BarInvoice[];
}

export interface ClientPaymentsData {
  figures: [PaymentFigure, PaymentFigure, PaymentFigure];
  months: MonthBar[];
}

/** The last `count` months up to `today`'s, oldest first, as « YYYY-MM ». */
export function lastMonths(today: string, count = 6): string[] {
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/**
 * The block's figures and bars for one client.
 * @param rows the client's invoices with their balances (sales-tables invoiceRows), drafts included or not
 * @param payments the organisation's payments (only those on `rows` count)
 * @param figures the client's figures of the list (client-table clientRows): balance, late balance, average delay
 * @param termDays the payment terms in days (« échéance 30 j »), null when unknown
 */
export function clientPayments(
  rows: InvoiceRow[],
  payments: Pick<Payment, 'inv' | 'date' | 'status' | 'amount'>[],
  figures: { balance: number; lateBalance: number; avgDaysToPay: number | null },
  termDays: number | null,
  today: string = todayISO(),
): ClientPaymentsData {
  const issued = rows.filter(r => r.status !== 'draft');
  const ids = new Set(issued.map(r => r.id));
  const own = payments.filter(p => p.status === 'completed' && ids.has(p.inv));

  // Reçu <année>, against the same date last year
  const { current, previous } = periodRanges('year', today);
  const sum = (from: string, to: string) => own.filter(p => p.date >= from && p.date <= to).reduce((s, p) => s + p.amount, 0);
  const received = sum(current.start, current.end);
  const before = sum(previous.start, previous.end);
  const pct = deltaPct(received, before);
  const lastYear = previous.start.slice(0, 4);
  const receivedFig: PaymentFigure = {
    label: `Reçu ${current.start.slice(0, 4)}`,
    value: millions(received),
    delta: pct === null ? undefined : deltaPill(pct),
    note: pct === null ? `rien en ${lastYear}` : `vs ${lastYear}`,
  };

  const dueFig: PaymentFigure = {
    label: 'À encaisser',
    value: millions(figures.balance),
    late: figures.lateBalance > 0,
    note: figures.lateBalance > 0 ? `dont ${millions(figures.lateBalance)} en retard`
      : figures.balance > 0 ? 'rien en retard' : 'tout est réglé',
    noteLate: figures.lateBalance > 0,
  };

  const terms = termDays === null ? null : termDays === 0 ? 'à réception' : `échéance ${days(termDays)}`;
  const delayFig: PaymentFigure = {
    label: 'Paie en',
    value: figures.avgDaysToPay === null ? '—' : days(Math.round(figures.avgDaysToPay)),
    note: terms ?? (figures.avgDaysToPay === null ? 'aucun règlement' : 'sur 12 mois'),
  };

  // Bars: invoices by month of issue
  const settled = new Map(settlementDelays(issued, own).map(d => [d.invoice.id, d.days]));
  const months: MonthBar[] = lastMonths(today).map(key => {
    const m = Number(key.slice(5, 7)) - 1;
    const bar: MonthBar = { key, short: SHORT[m], long: MONTHS[m].charAt(0).toUpperCase() + MONTHS[m].slice(1), total: 0, paid: 0, waiting: 0, late: 0, invoices: [] };
    for (const r of issued.filter(x => x.issued.startsWith(key)).sort((a, b) => a.issued.localeCompare(b.issued))) {
      const paidPart = r.status === 'paid' ? r.amount : r.paid;
      const latePart = r.status === 'overdue' ? r.balance : 0;
      const waitPart = r.status === 'pending' ? r.balance : 0;
      bar.paid += paidPart;
      bar.late += latePart;
      bar.waiting += waitPart;
      bar.total += r.amount;
      const state: BarState = r.status === 'paid' ? 'paid' : r.status === 'overdue' ? 'late' : 'waiting';
      const d = settled.get(r.id);
      const text = state === 'paid' ? (d === undefined ? 'payée' : `payée ${days(d)}`)
        : state === 'late' ? `retard ${days(daysOverdue(r.due, today))}`
        : `due ${ddmm(r.due)}`;
      bar.invoices.push({ id: r.id, ref: invoiceRef(r), amount: millions(r.amount), state, text });
    }
    return bar;
  });

  return { figures: [receivedFig, dueFig, delayFig], months };
}

/** What a bar says to a screen reader: « Novembre : 1,0 M. FAC-0041, 0,6 M, payée 21 j. » */
export function barLabel(bar: MonthBar): string {
  if (bar.invoices.length === 0) return `${bar.long} : aucune facture`;
  return `${bar.long} : ${millions(bar.total)}. ${bar.invoices.map(i => `${i.ref}, ${i.amount}, ${i.text}`).join(' ; ')}.`;
}
