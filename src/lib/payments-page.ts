// Paiements, lot 2, as plain data: the four figures at the top (each with its
// context), the « À encaisser » list (late first), the method chips and the
// « À rapprocher / Rapprochés » groups of the payments table, and the green
// line after « Rapprocher ».

import { fmtCompact } from '@/data';
import type { StripItem } from '@/components/DataTable';
import type { StatusFilter } from '@/lib/data-table';
import { deltaPct, deltaPill } from '@/lib/compare';
import { sixMonthsBefore } from '@/lib/client-table';
import { periodRanges } from '@/lib/dashboard-periods';
import { effectiveStatus, invoiceBalance, daysOverdue } from '@/lib/invoice-status';
import { averagePaymentDelay } from '@/lib/payment-delay';
import { PAY_METHOD_LABEL } from '@/lib/payment-form';
import { fcfa } from '@/lib/payment-flow';
import { reconcileStatus } from '@/lib/sales-tables';
import type { CreditNote, Invoice, Payment, PayMethod } from '@/lib/schemas';

const NBSP = '\u00a0';
type Notes = Pick<CreditNote, 'invoiceId' | 'amount'>[];

/** « 3,6 M », the unit kept on the number's line. */
export const compact = (n: number) => fmtCompact(n).replace(' M', `${NBSP}M`);

/** « 1 paiement », « 3 paiements » (0 takes the singular, as in French). */
export const plural = (n: number, one: string, many: string) => `${n}${NBSP}${n > 1 ? many : one}`;

/** « décembre » for a day of December. */
export function monthName(day: string): string {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('fr-FR', { month: 'long', timeZone: 'UTC' });
}

const dayBefore = (day: string) => new Date(Date.parse(day + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);

// ── « À encaisser » ──────────────────────────────────────────────

export interface CollectItem {
  invoice: Invoice;
  /** Left to pay, credit notes and completed payments taken off */
  balance: number;
  /** Already received on it */
  paid: number;
  late: boolean;
  daysLate: number;
}

/** Late first (most late first), then by due date. */
export function collectOrder(a: CollectItem, b: CollectItem): number {
  if (a.late !== b.late) return a.late ? -1 : 1;
  return a.invoice.due.localeCompare(b.invoice.due) || a.invoice.id.localeCompare(b.invoice.id);
}

/** Open invoices with something left to pay, in the order to chase them. */
export function toCollect(invoices: Invoice[], payments: Payment[], creditNotes: Notes, today: string): CollectItem[] {
  return invoices
    .filter(i => i.status === 'pending' || i.status === 'overdue')
    .map(i => {
      const b = invoiceBalance(i, payments, creditNotes);
      const late = effectiveStatus(i, today) === 'overdue';
      // An invoice marked late before its due date still counts one day, so the row and the dialog always say « en retard de N j »
      return { invoice: i, balance: b.balance, paid: b.paid, late, daysLate: late ? Math.max(1, daysOverdue(i.due, today)) : 0 };
    })
    .filter(it => it.balance > 0)
    .sort(collectOrder);
}

/** The list with the rows whose green line still shows put back in their place (they left it once paid). */
export function withHeld(list: CollectItem[], held: Map<string, CollectItem>): CollectItem[] {
  const ids = new Set(list.map(it => it.invoice.id));
  const back = [...held.values()].filter(it => !ids.has(it.invoice.id));
  return back.length ? [...list, ...back].sort(collectOrder) : list;
}

/** « en retard de 34 j » or « échéance le 13 déc. » */
export function collectWhen(it: CollectItem, fmtDay: (d: string) => string): string {
  if (it.late) return it.daysLate > 0 ? `en retard de ${it.daysLate}${NBSP}j` : 'en retard';
  return `échéance le ${fmtDay(it.invoice.due)}`;
}

/** Grey line under the invoice, as on the board: « reste 800 000 F CFA ». */
export function collectSub(it: CollectItem): string {
  return `reste ${fcfa(it.balance)}`;
}

/** « 11 factures · 7 800 000 F CFA » */
export function collectSummary(list: CollectItem[]): string {
  return `${plural(list.length, 'facture', 'factures')} · ${fcfa(list.reduce((s, it) => s + it.balance, 0))}`;
}

/** Grey line of the green line once an invoice is paid off. */
export const PAID_OFF_SUB = `Rejoint le tableau des paiements dans 8${NBSP}s`;

// ── The four figures ─────────────────────────────────────────────

export function paymentsStrip(invoices: Invoice[], payments: Payment[], creditNotes: Notes, today: string): StripItem[] {
  const { current, previous } = periodRanges('month', today);
  const done = payments.filter(p => p.status === 'completed');
  const inRange = (r: { start: string; end: string }) => done.filter(p => p.date >= r.start && p.date <= r.end);
  const now = inRange(current);
  const before = inRange(previous);
  const got = now.reduce((s, p) => s + p.amount, 0);
  const gotBefore = before.reduce((s, p) => s + p.amount, 0);
  const pct = deltaPct(got, gotBefore);

  const open = toCollect(invoices, payments, creditNotes, today);
  const late = open.filter(it => it.late);
  const lateAmount = late.reduce((s, it) => s + it.balance, 0);

  // This month's settlements against the 6 months before it
  const delay = averagePaymentDelay(invoices, done, { from: current.start, to: current.end });
  const refDelay = averagePaymentDelay(invoices, done, { from: sixMonthsBefore(current.start), to: dayBefore(current.start) });
  const days = delay.avgDays === null ? null : Math.round(delay.avgDays);
  const refDays = refDelay.avgDays === null ? null : Math.round(refDelay.avgDays);
  let delayPill: StripItem['delta'];
  if (days !== null && refDays !== null) {
    const diff = days - refDays;
    delayPill = diff === 0 ? { text: 'stable' } : { text: `${diff > 0 ? '+' : '−'}${Math.abs(diff)}${NBSP}j`, tone: diff > 0 ? 'late' : 'good' };
  }

  const toMatch = done.filter(p => reconcileStatus(p) === 'to_match');
  const toMatchAmount = toMatch.reduce((s, p) => s + p.amount, 0);
  const month = monthName(current.start);
  const prevMonth = monthName(previous.start);

  return [
    {
      label: `Encaissé en ${month}`,
      value: compact(got), unit: 'F CFA',
      delta: pct === null ? undefined : deltaPill(pct),
      note: `${gotBefore > 0 ? `vs ${prevMonth} ${compact(gotBefore)}` : `rien en ${prevMonth}`} · ${plural(now.length, 'paiement', 'paiements')}`,
    },
    {
      label: 'À encaisser',
      value: compact(open.reduce((s, it) => s + it.balance, 0)), unit: 'F CFA',
      delta: lateAmount > 0 ? { text: `${compact(lateAmount)} en retard`, tone: 'late' } : { text: 'rien en retard', tone: 'good' },
      note: open.length === 0 ? 'rien à encaisser' : `${plural(open.length, 'facture ouverte', 'factures ouvertes')} · ${late.length} en retard`,
    },
    {
      label: 'Délai moyen de paiement',
      value: days === null ? '—' : String(days), unit: days === null ? undefined : 'jours',
      delta: delayPill,
      note: days === null
        ? `aucune facture réglée en ${month}`
        : refDays === null ? 'pas de référence sur 6 mois' : `vs moyenne des 6 derniers mois (${refDays}${NBSP}j)`,
    },
    {
      label: 'À rapprocher',
      value: String(toMatch.length), unit: toMatch.length > 1 ? 'paiements' : 'paiement',
      note: toMatch.length ? `${compact(toMatchAmount)} F CFA absents du relevé` : 'tout est rapproché',
    },
  ];
}

// ── The payments table ───────────────────────────────────────────

/** Method chips (counts come from the table); PI-SPI only once there is one. */
export function methodFilters(payments: Pick<Payment, 'method'>[]): StatusFilter<Payment>[] {
  const only = (methods: PayMethod[]) => (p: Payment) => methods.includes(p.method);
  const list: StatusFilter<Payment>[] = [
    { key: 'momo', label: PAY_METHOD_LABEL.momo, match: only(['momo']) },
    { key: 'wire', label: PAY_METHOD_LABEL.wire, match: only(['wire']) },
    { key: 'cash_cheque', label: 'Espèces et chèques', match: only(['cash', 'cheque']) },
  ];
  if (payments.some(p => p.method === 'pispi')) list.push({ key: 'pispi', label: PAY_METHOD_LABEL.pispi, match: only(['pispi']) });
  return list;
}

/** « 6 paiements · 1 900 000 F CFA » */
export function paymentsSummary(rows: Pick<Payment, 'amount'>[]): string {
  return `${plural(rows.length, 'paiement', 'paiements')} · ${fcfa(rows.reduce((s, p) => s + p.amount, 0))}`;
}

/** The green line after « Rapprocher » (or after taking a match back). */
export function reconcileConfirmText(reconciled: boolean): string {
  return reconciled ? 'Rapproché avec le relevé' : 'Remis à rapprocher';
}

export function reconcileConfirmSub(p: Pick<Payment, 'amount'>, clientName: string, invoiceRef: string | undefined): string {
  return [fcfa(p.amount), clientName, invoiceRef].filter(Boolean).join(' · ');
}
