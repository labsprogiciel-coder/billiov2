// Figures for the client list and record of the ERP look (PRO-169), from the
// invoices with their balances (src/lib/sales-tables.ts invoiceRows), so a
// partly paid invoice or a credit note counts for what it is.

import type { ClientRecord, Payment, Quote } from '@/lib/schemas';
import type { InvoiceRow } from '@/lib/sales-tables';
import { todayISO } from '@/lib/invoice-status';
import { averageDays, settlementDelays } from '@/lib/payment-delay';
import { invoiceRef } from '@/lib/invoice-number';

export interface ClientFigures {
  /** Issued this calendar year (drafts left out). */
  invoicedYear: number;
  /**
   * Issued the year before, up to the same day of the year when `year` is the
   * current one (the 7 December is compared with the 7 December), else the whole year.
   */
  invoicedPrevYear: number;
  /** Received on its invoices issued this calendar year. */
  paidYear: number;
  /** Issued since the start (drafts left out). */
  invoicedAll: number;
  /** Received on its issued invoices. */
  paid: number;
  balance: number;
  /** Some of the balance is past due. */
  late: boolean;
  /** Still due on its late invoices. */
  lateBalance: number;
  /** Pending or late invoices with something still due. */
  openInvoices: number;
  /** Late invoices with something still due. */
  lateInvoices: number;
  /** The late invoice due first (the one to remind), or null. */
  oldestLate: { id: string; due: string } | null;
  /** Its latest issued invoice, or null. */
  lastInvoice: { id: string; ref: string; issued: string } | null;
  /**
   * Average days between issue and full payment of its invoices settled in the last `delayMonths` months (6 by
   * default, 12 on the Contacts page); null without any (or without payments).
   */
  avgDaysToPay: number | null;
  invoices: number;
}

export type ClientRow = ClientRecord & ClientFigures;

const EMPTY: ClientFigures = {
  invoicedYear: 0, invoicedPrevYear: 0, paidYear: 0, invoicedAll: 0, paid: 0, balance: 0, late: false, lateBalance: 0,
  openInvoices: 0, lateInvoices: 0, oldestLate: null, lastInvoice: null, avgDaysToPay: null, invoices: 0,
};

/** The day `months` calendar months before `today` (clamped to the end of a shorter month). */
export function monthsBefore(today: string, months: number): string {
  const [y, m, d] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 - months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** The day six calendar months before `today` (clamped to the end of a shorter month). */
export function sixMonthsBefore(today: string): string {
  return monthsBefore(today, 6);
}

/**
 * Each client's figures. Without `payments` the average delay to pay stays null;
 * with them it counts the invoices settled in the `delayMonths` months up to `today`.
 */
export function clientRows(
  clients: ClientRecord[], invoices: InvoiceRow[], year: number,
  payments?: Pick<Payment, 'inv' | 'date' | 'status'>[], today: string = todayISO(), delayMonths = 6,
): ClientRow[] {
  const by = new Map<string, ClientFigures>();
  // The previous year up to today's day of the year, when `year` is the current one
  const prevYear = String(year - 1);
  const prevUntil = today.startsWith(String(year)) ? today.slice(5) : '12-31';
  for (const inv of invoices) {
    if (inv.status === 'draft') continue;
    const f = { ...(by.get(inv.client) ?? EMPTY) };
    const received = inv.status === 'paid' ? inv.amount : inv.paid;
    f.invoices += 1;
    f.invoicedAll += inv.amount;
    if (inv.issued.startsWith(String(year))) { f.invoicedYear += inv.amount; f.paidYear += received; }
    if (inv.issued.startsWith(prevYear) && inv.issued.slice(5) <= prevUntil) f.invoicedPrevYear += inv.amount;
    f.paid += received;
    f.balance += inv.balance;
    if (inv.status === 'overdue' && inv.balance > 0) {
      f.late = true; f.lateBalance += inv.balance; f.lateInvoices += 1;
      if (!f.oldestLate || inv.due < f.oldestLate.due) f.oldestLate = { id: inv.id, due: inv.due };
    }
    if ((inv.status === 'pending' || inv.status === 'overdue') && inv.balance > 0) f.openInvoices += 1;
    if (!f.lastInvoice || inv.issued > f.lastInvoice.issued) f.lastInvoice = { id: inv.id, ref: invoiceRef(inv), issued: inv.issued };
    by.set(inv.client, f);
  }
  if (payments) {
    const days = new Map<string, number[]>();
    for (const d of settlementDelays(invoices, payments, { from: monthsBefore(today, delayMonths), to: today })) {
      days.set(d.invoice.client, [...(days.get(d.invoice.client) ?? []), d.days]);
    }
    for (const [code, list] of days) by.set(code, { ...(by.get(code) ?? EMPTY), avgDaysToPay: averageDays(list) });
  }
  return clients.map(c => ({ ...c, ...(by.get(c.code) ?? EMPTY) }));
}

/** A client's documents, newest first, for its record. */
export function clientDocuments<I extends { client: string; issued: string }, Q extends Pick<Quote, 'client' | 'issued'>>(
  code: string, invoices: I[], quotes: Q[], limit = 5,
): { invoices: I[]; quotes: Q[]; invoiceCount: number; quoteCount: number } {
  const newest = <T extends { issued: string }>(a: T, b: T) => b.issued.localeCompare(a.issued);
  const inv = invoices.filter(i => i.client === code).sort(newest);
  const quo = quotes.filter(q => q.client === code).sort(newest);
  return { invoices: inv.slice(0, limit), quotes: quo.slice(0, limit), invoiceCount: inv.length, quoteCount: quo.length };
}
