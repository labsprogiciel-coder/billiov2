// The words of the invoice page's right rail: the « À faire » box (what the
// invoice still waits for), the grey line under « Reste dû », and the client's
// figures with their context (open invoices, late part, payment delay).
// Pure, so the page and its tests share them.

import { fmt } from '@/data';
import { daysOverdue, todayISO } from '@/lib/invoice-status';
import { clientRows } from '@/lib/client-table';
import { invoiceRows } from '@/lib/sales-tables';
import type { ClientRecord, CreditNote, Invoice, Payment } from '@/lib/schemas';

const NBSP = ' ';
const DAY = 86_400_000;

/** « 450 000 F CFA », unit kept on the number's line. */
const fcfa = (n: number) => `${fmt(n)}${NBSP}F${NBSP}CFA`;
/** « 12 j » */
const days = (n: number) => `${n}${NBSP}j`;

/** « 25 nov. » (« 25 nov. 2025 » for another year than `today`'s). */
export function shortDate(iso: string, today: string = todayISO()): string {
  const d = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return iso;
  const sameYear = iso.slice(0, 4) === today.slice(0, 4);
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** Whole days from `today` to `due` (negative once past). */
function daysUntil(due: string, today: string): number {
  const ms = Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z');
  return Number.isFinite(ms) ? Math.round(ms / DAY) : 0;
}

/** « dans 5 j », « aujourd’hui », « demain ». */
function dueIn(n: number): string {
  if (n <= 0) return 'aujourd’hui';
  if (n === 1) return 'demain';
  return `dans ${days(n)}`;
}

type TodoInvoice = Pick<Invoice, 'status' | 'due'>;

/** What the « À faire » box shows; null once there is nothing left to do (paid, or nothing due). */
export type InvoiceTodo =
  | { kind: 'late'; pill: string; line: string }
  | { kind: 'due'; pill: string; line: string }
  | { kind: 'draft'; line: string };

export function invoiceTodo(invoice: TodoInvoice, amountDue: number, today: string = todayISO()): InvoiceTodo | null {
  if (invoice.status === 'draft') return { kind: 'draft', line: `Brouillon · pas encore émise` };
  if (invoice.status !== 'pending' && invoice.status !== 'overdue') return null;
  if (amountDue <= 0) return null;
  const late = daysOverdue(invoice.due, today);
  if (invoice.status === 'overdue' || late > 0) {
    return { kind: 'late', pill: `En retard de ${days(Math.max(1, late))}`, line: `Échue le ${shortDate(invoice.due, today)} · reste ${fcfa(amountDue)}` };
  }
  const n = daysUntil(invoice.due, today);
  return {
    kind: 'due',
    pill: n <= 0 ? 'Échue aujourd’hui' : `Échéance ${dueIn(n)}`,
    line: `Échéance le ${shortDate(invoice.due, today)} · reste ${fcfa(amountDue)}`,
  };
}

/**
 * The grey line under « Reste dû »: what it is out of, and where the due date stands.
 * « sur 1 200 000 · en retard de 12 j (échéance 25 nov.) », « sur 1 200 000 · échéance dans 5 j ».
 */
export function dueNote(invoice: TodoInvoice, total: number, amountDue: number, today: string = todayISO()): string {
  const of = `sur ${fmt(total)}`;
  if (invoice.status === 'draft') return 'pas encore émise';
  if (invoice.status === 'paid' || amountDue <= 0) return `${of} · soldée`;
  const late = daysOverdue(invoice.due, today);
  if (invoice.status === 'overdue' || late > 0) return `${of} · en retard de ${days(Math.max(1, late))} (échéance ${shortDate(invoice.due, today)})`;
  return `${of} · échéance ${dueIn(daysUntil(invoice.due, today))}`;
}

/**
 * Days of the organisation's payment terms (« Net 30 jours » → 30, « À réception » → 0);
 * null when the text says no number of days.
 */
export function termDays(terms: string | undefined | null): number | null {
  const t = (terms ?? '').trim();
  if (!t) return null;
  if (/r[ée]ception/i.test(t)) return 0;
  const m = t.match(/(\d+)\s*j/i);
  return m ? Number(m[1]) : null;
}

/** Days between an invoice's issue and due dates (its own term), or null if unreadable. */
export function invoiceTermDays(invoice: Pick<Invoice, 'issued' | 'due'>): number | null {
  const n = daysUntil(invoice.due, invoice.issued);
  return Number.isFinite(n) && n >= 0 && invoice.due && invoice.issued ? n : null;
}

export interface ClientCardFigures {
  /** What the client still owes on its issued invoices */
  balance: number;
  /** « 4 factures ouvertes » part of the line */
  balanceNote: string;
  /** « dont 1 450 000 en retard », shown in red; absent when nothing is late */
  lateNote?: string;
  /** « 23 j », or « — » without any invoice settled in 6 months */
  delay: string;
  /** « sur les 6 derniers mois · vous accordez 30 j » */
  delayNote: string;
}

/**
 * The client card's context lines, from the same figures as the client list
 * (src/lib/client-table.ts: open invoices, late balance, average days to pay
 * over the last 6 months).
 */
export function clientCardFigures(
  code: string,
  data: { invoices: Invoice[]; payments: Payment[]; creditNotes: Pick<CreditNote, 'invoiceId' | 'amount'>[] },
  terms: { org?: string; invoice?: Pick<Invoice, 'issued' | 'due'> },
  today: string = todayISO(),
): ClientCardFigures {
  const rows = invoiceRows(data.invoices.filter(i => i.client === code), data.payments, data.creditNotes);
  // Only the figures are read: the record's other fields don't matter here
  const [f] = clientRows([{ code } as ClientRecord], rows, Number(today.slice(0, 4)), data.payments, today);
  const open = f.openInvoices;
  const balanceNote = open === 0 ? 'aucune facture ouverte' : open === 1 ? 'sur 1 facture ouverte' : `sur ${open} factures ouvertes`;
  const lateNote = f.lateBalance > 0 ? `dont ${fmt(f.lateBalance)} en retard` : undefined;

  const org = termDays(terms.org);
  const own = terms.invoice ? invoiceTermDays(terms.invoice) : null;
  const granted = org !== null
    ? (org === 0 ? 'paiement à réception' : `vous accordez ${days(org)}`)
    : own !== null ? `échéance ${days(own)}` : null;

  if (f.avgDaysToPay === null) {
    return { balance: f.balance, balanceNote, lateNote, delay: '—', delayNote: ['aucune facture soldée en 6 mois', granted].filter(Boolean).join(' · ') };
  }
  return {
    balance: f.balance, balanceNote, lateNote,
    delay: days(Math.round(f.avgDaysToPay)),
    delayNote: ['sur les 6 derniers mois', granted].filter(Boolean).join(' · '),
  };
}
