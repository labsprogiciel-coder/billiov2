// The shared « Encaisser » and « Relancer » flows as plain data: the line that
// confirms a payment or a reminder in place (ConfirmRow), the error messages,
// and the invoice as the payment dialog needs it. The hooks that run the flows
// are src/lib/use-payment-flow.ts and src/lib/use-reminder-flow.tsx.

import { fmt } from '@/data';
import { invoiceBalance } from '@/lib/invoice-status';
import { invoiceRef } from '@/lib/invoice-number';
import { PAY_METHOD_LABEL } from '@/lib/payment-form';
import type { PaymentDialogInvoice } from '@/components/PaymentDialog';
import { taxSummary } from '@/lib/tax-groups';
import { chargesVat } from '@/lib/vat';
import type { Invoice, LineItem, Payment, PayMethod, ServiceWithholdingScenario } from '@/lib/schemas';

const NBSP = ' ';
/** « 450 000 F CFA », with the unit kept on the number's line. */
export const fcfa = (n: number) => `${fmt(n)}${NBSP}F${NBSP}CFA`;
/** « « Réglé » » with French spacing inside the quotes. */
const quoted = (s: string) => `«${NBSP}${s}${NBSP}»`;

/** A payment just recorded, as its confirmation line and its « Annuler » need it. */
export interface PaymentConfirmation {
  /** The invoice: one line per invoice, a new payment on it replaces the line. */
  invoiceId:          string;
  invoiceRef:         string;
  clientName:         string;
  paymentId:          string;
  method:             PayMethod;
  /** Settled, withholdings included, in F CFA */
  amount:             number;
  /** What is left to pay after it */
  balance:            number;
  /** False when the payment was saved but its journal entry was not */
  accountingOk:       boolean;
  tvaRetenue:         number;
  serviceWithholding: number;
  /** The line: « Paiement de 450 000 F CFA enregistré · FAC-0144 soldée » */
  text:               string;
  /** The grey part after it, if any */
  sub?:               string;
}

/**
 * How the line words the payment.
 * - `recorded` (lists, invoice page): « Paiement de 450 000 F CFA enregistré · FAC-0144 soldée »
 * - `encashed` (Paiements, « À encaisser »): « Encaissé 1 250 000 F CFA · Mobile Money · FAC-0131 soldée »
 * - `short` (narrow rails: invoice page, client panel): « Mobile Money 450 000 F CFA enregistré »,
 *   the outcome goes in the grey line (paymentOutcomeSub)
 */
export type PaymentConfirmStyle = 'recorded' | 'encashed' | 'short';

export function paymentConfirmText(
  p: Pick<PaymentConfirmation, 'amount' | 'invoiceRef' | 'balance' | 'method'>,
  style: PaymentConfirmStyle = 'recorded',
): string {
  const outcome = p.balance > 0 ? `reste ${fcfa(p.balance)}` : `${p.invoiceRef} soldée`;
  if (style === 'short') return `${PAY_METHOD_LABEL[p.method]} ${fcfa(p.amount)} enregistré`;
  if (style === 'encashed') {
    return [`Encaissé ${fcfa(p.amount)}`, PAY_METHOD_LABEL[p.method], p.balance > 0 ? `${p.invoiceRef} · ${outcome}` : outcome].join(' · ');
  }
  return p.balance > 0
    ? `Paiement de ${fcfa(p.amount)} enregistré · ${p.invoiceRef} · ${outcome}`
    : `Paiement de ${fcfa(p.amount)} enregistré · ${outcome}`;
}

/**
 * The grey line under a `short` confirmation: « Facture soldée » or « reste 10 000 F CFA »;
 * with `withRef` (where several invoices show), « FAC-0144 soldée » or « FAC-0144 · reste … ».
 */
export function paymentOutcomeSub(p: Pick<PaymentConfirmation, 'invoiceRef' | 'balance'>, withRef = false): string {
  if (p.balance > 0) return withRef ? `${p.invoiceRef} · reste ${fcfa(p.balance)}` : `reste ${fcfa(p.balance)}`;
  return withRef ? `${p.invoiceRef} soldée` : 'Facture soldée';
}

/** The default grey line: where the row goes once the line is gone. */
export const SETTLED_SUB = `La ligne rejoint ${quoted('Réglé')} dans 8${NBSP}s`;
/** Replaces the grey line when the journal entry failed: the payment is saved, the books are not. */
export const ACCOUNTING_FAILED_SUB = 'Écriture comptable non passée : à vérifier';

/** The grey line: the caller's (or « rejoint Réglé » once settled), unless the books need a look. */
export function paymentConfirmSub(accountingOk: boolean, sub: string | undefined): string | undefined {
  return accountingOk ? sub : ACCOUNTING_FAILED_SUB;
}

/** Said when « Annuler » took the payment back but its counter-entry failed (the line is gone by then). */
export const UNDO_ACCOUNTING_FAILED = 'Paiement annulé, mais la contre-passation a échoué. Vérifiez la comptabilité.';

/** An error from settleInvoicePayment, as the payment dialog shows it. */
export function settleErrorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Le paiement n\'a pas été enregistré. Réessayez.';
}

/** An error from undoInvoicePayment (already in French for known refusals), as the line shows it. */
export function undoErrorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'L’annulation a échoué.';
}

/**
 * An invoice as the payment dialog needs it, from a list that has no lines nor credit notes:
 * the balance is the amount less completed payments (and `creditNotes` when given). No
 * « Retenues » section: the VAT and the net amount come from the lines (pass `withholding`
 * when you have them).
 */
export function paymentDialogInvoice(
  invoice: Pick<Invoice, 'id' | 'number' | 'amount' | 'due'>,
  opts: { payments: Payment[]; clientName: string; creditNotes?: { invoiceId: string; amount: number }[]; withholding?: PaymentDialogInvoice['withholding'] },
): PaymentDialogInvoice {
  return {
    id:         invoice.id,
    ref:        invoiceRef(invoice),
    clientName: opts.clientName,
    balance:    invoiceBalance(invoice, opts.payments, opts.creditNotes).balance,
    due:        invoice.due,
    withholding: opts.withholding,
  };
}

/**
 * What the payment dialog's « Retenues » section needs, from the invoice's lines: whether the
 * organisation charges VAT, the invoice's VAT and its net amount before tax (after the discount),
 * and the client's withholding scenario. Shared by the invoice page and the Factures list.
 */
export function invoiceWithholding(
  lines: Pick<LineItem, 'qty' | 'price' | 'taxGroup'>[],
  opts: { discountPct?: number; taxRegime: string | undefined; scenario?: ServiceWithholdingScenario },
): NonNullable<PaymentDialogInvoice['withholding']> {
  const vat = chargesVat(opts.taxRegime);
  const { net, tax } = taxSummary(lines, opts.discountPct ?? 0, vat);
  return { chargesVat: vat, vatAmount: tax, netHT: net, scenario: opts.scenario };
}

/** A reminder handed to the email app or WhatsApp. */
export type ReminderChannel = 'email' | 'whatsapp';

export interface ReminderConfirmation {
  invoiceId:  string;
  clientName: string;
  /** « Relance préparée pour Kossi BTP » */
  text:       string;
  /** « par email · FAC-0144 » */
  sub:        string;
}

export function reminderConfirmText(clientName: string): string {
  return `Relance préparée pour ${clientName}`;
}

export function reminderConfirmSub(channel: ReminderChannel, ref: string): string {
  return `${channel === 'email' ? 'par email' : 'par WhatsApp'} · ${ref}`;
}

/**
 * « par WhatsApp · FAC-0041 · la ligne disparaît dans 8 s »: the grey line of a confirmation that
 * says how long it stays (« Ça vous attend » on the dashboard). `delayMs` is the line's countdown.
 */
export function withCountdownHint(sub: string, delayMs: number): string {
  return `${sub} · la ligne disparaît dans ${Math.round(delayMs / 1000)} s`;
}

/** « 450 000 F » (the dashboard's short unit), kept on one line. */
const shortF = (n: number) => `${fmt(n)}${NBSP}F`;

/** « Rapprocher » on the dashboard: « 450 000 F rapproché · FAC-2026-0044 ». */
export function incomingSettledText(amount: number, invoiceRef: string): string {
  return `${shortF(amount)} rapproché · ${invoiceRef}`;
}

/** Its grey line: « Facture passée en « Payée » » once nothing is left, else what is. */
export function incomingSettledSub(balance: number): string {
  return balance > 0 ? `Reste ${shortF(balance)} à encaisser` : `Facture passée en ${quoted('Payée')}`;
}
