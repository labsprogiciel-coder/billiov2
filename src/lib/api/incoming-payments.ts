// Payments received online (PRO-189): every payment Paygate confirmed, matched to its invoice or waiting for a
// person (« À vérifier »). Written by the server (Paygate's webhook) and, for « Rapprocher » on the dashboard, by
// settle_incoming_payment / undo_incoming_settlement (20261217_incoming_payment_settlement.sql): the app reads,
// and never writes the table itself.
import { supabase } from '@/lib/supabase';
import { MOCK_INCOMING } from '@/data';
import { recordInvoicePaymentEntry, reverseInvoicePaymentEntry } from '@/lib/api/accounting';
import { nextPaymentId, UNDO_ERRORS } from '@/lib/api/payments';
import type { Invoice, Payment } from '@/lib/schemas';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

export interface IncomingPayment {
  id: string; source: 'paygate' | 'statement'; externalRef: string; invoiceId: string | null;
  amount: number; commission: number; net: number; status: 'matched' | 'to_check'; detail: string | null;
  paymentId: string | null; payoutStatus: 'pending' | 'paid' | 'none'; receivedAt: string;
  /** When a person matched it by hand (« Rapprocher »); absent for Paygate's own matches. */
  matchedAt?: string;
}

// Demo mode: the rows live here, so « Rapprocher » and « Annuler » survive a refetch
let mockRows: IncomingPayment[] | null = null;
const mockStore = () => (mockRows ??= MOCK_INCOMING.map(r => ({ ...r })));

export async function fetchIncomingPayments(orgId: string): Promise<IncomingPayment[]> {
  if (MOCK) return mockStore().map(r => ({ ...r }));
  const { data, error } = await supabase.from('incoming_payments')
    .select('id, source, external_ref, invoice_id, amount, commission, net, status, detail, payment_id, payout_status, received_at, matched_at')
    .eq('org_id', orgId).order('received_at', { ascending: false }).limit(200);
  if (error) throw error;
  return (data ?? []).map((r: Record<string, unknown>) => ({
    id: String(r.id), source: r.source as IncomingPayment['source'], externalRef: String(r.external_ref), invoiceId: (r.invoice_id as string | null) ?? null,
    amount: Number(r.amount), commission: Number(r.commission), net: Number(r.net), status: r.status as IncomingPayment['status'],
    detail: (r.detail as string | null) ?? null, paymentId: (r.payment_id as string | null) ?? null,
    payoutStatus: r.payout_status as IncomingPayment['payoutStatus'], receivedAt: String(r.received_at),
    matchedAt: r.matched_at ? String(r.matched_at) : undefined,
  }));
}

/** Why settle_incoming_payment refused, in French (its hints, and those of record_invoice_payment it calls). */
export const SETTLE_INCOMING_ERRORS: Record<string, string> = {
  incoming_not_found: 'Ce paiement n’existe plus.',
  already_matched:    'Ce paiement vient d’être rapproché.',
  not_settleable:     'Ce paiement se vérifie depuis la page Paiements.',
  not_allowed:        'Vous ne pouvez pas rapprocher ce paiement.',
  invoice_not_found:  'Cette facture est introuvable.',
  invoice_not_open:   'Cette facture n’est plus en attente de paiement.',
  exceeds_balance:    'Le montant dépasse le reste dû de la facture.',
  invalid_amount:     'Ce paiement n’a pas de montant à rapprocher.',
  other_owner:        'Ce paiement concerne la facture d’un collègue.',
};

/** Refusals after which the row on screen is out of date: someone else settled it, it is gone, or it isn't this user's. */
export const STALE_INCOMING_HINTS = ['already_matched', 'incoming_not_found', 'not_settleable', 'other_owner'] as const;

/** A refusal of settle_incoming_payment: its message in French, and its hint. */
export class IncomingSettleError extends Error {
  readonly hint: string;
  constructor(hint: string, message = SETTLE_INCOMING_ERRORS[hint] ?? hint) {
    super(message);
    this.name = 'IncomingSettleError';
    this.hint = hint;
  }
}

/** The row this refusal is about no longer waits for this user: drop it from the screen. */
export const isStaleIncoming = (err: unknown): boolean =>
  err instanceof IncomingSettleError && (STALE_INCOMING_HINTS as readonly string[]).includes(err.hint);

export interface IncomingSettlement {
  /** The payment recorded on the invoice (source 'online', method PI-SPI) */
  payment:       Payment;
  invoiceStatus: Invoice['status'];
  /** What is left to pay on the invoice after it */
  balance:       number;
  /** False when the payment was saved but its journal entry failed */
  accountingOk:  boolean;
}

/**
 * « Rapprocher »: settles a payment received online on the invoice the user chose. settle_incoming_payment records
 * it through record_invoice_payment (the path of every payment: same checks, numbering and invoice status) and
 * marks the row matched, in one transaction. The journal entry is then written as for any payment
 * (recordInvoicePaymentEntry: D 521 / C 411 on the day it was received); if that fails the payment stays and
 * `accountingOk` is false.
 */
export async function settleIncomingPayment(
  orgId: string,
  opts: {
    incomingId:     string;
    invoiceId:      string;
    clientName:     string;
    /** Shown as « Saisi par » until the list reloads (the database stores its own) */
    recordedBy?:    string;
    /** Demo mode only: the database knows the amount, the day and what is left to pay */
    amount?:        number;
    receivedAt?:    string;
    balanceBefore?: number;
  },
): Promise<IncomingSettlement> {
  let result: {
    payment_id: string; client_code: string; invoice_status: Invoice['status']; balance: number | string;
    amount: number | string; date: string; ref: string;
  };
  if (MOCK) {
    const row = mockStore().find(r => r.id === opts.incomingId);
    if (!row) throw new IncomingSettleError('incoming_not_found');
    if (row.status !== 'to_check') throw new IncomingSettleError('already_matched');
    const balance = Math.max(0, (opts.balanceBefore ?? row.amount) - row.amount);
    if ((opts.balanceBefore ?? row.amount) < row.amount) throw new IncomingSettleError('exceeds_balance');
    const id = await nextPaymentId(orgId);
    Object.assign(row, { status: 'matched', paymentId: id, invoiceId: opts.invoiceId, matchedAt: new Date().toISOString(),
      mockBefore: { invoiceId: row.invoiceId, detail: row.detail }, detail: null });
    result = { payment_id: id, client_code: '', invoice_status: balance > 0 ? 'pending' : 'paid', balance,
      amount: row.amount, date: (opts.receivedAt ?? row.receivedAt).slice(0, 10), ref: `Paygate ${row.externalRef}` };
  } else {
    const { data, error } = await supabase.rpc('settle_incoming_payment', {
      p_org_id:      orgId,
      p_incoming_id: opts.incomingId,
      p_invoice_id:  opts.invoiceId,
    });
    if (error) throw error.hint && SETTLE_INCOMING_ERRORS[error.hint] ? new IncomingSettleError(error.hint) : new Error(error.message);
    result = data as typeof result;
  }

  const amount = Number(result.amount);
  const payment: Payment = {
    id:     result.payment_id,
    date:   result.date,
    client: result.client_code,
    inv:    opts.invoiceId,
    method: 'pispi',
    ref:    result.ref,
    amount,
    status: 'completed',
    source: 'online',
    createdByName: opts.recordedBy,
  };

  let accountingOk = true;
  try {
    await recordInvoicePaymentEntry(orgId, { invoiceId: opts.invoiceId, total: amount, date: result.date, clientName: opts.clientName });
  } catch (err) {
    console.error('[recordInvoicePaymentEntry] failed:', err);
    accountingOk = false;
  }

  return { payment, invoiceStatus: result.invoice_status, balance: Number(result.balance), accountingOk };
}

export interface IncomingSettlementUndo {
  invoiceStatus: Invoice['status'];
  balance:       number;
  /** False when the settlement was undone but its counter-entry failed */
  accountingOk:  boolean;
}

/**
 * « Annuler » right after settleIncomingPayment: undo_incoming_settlement deletes the payment, opens the invoice
 * again and puts the row back « À vérifier » as it was, in one transaction; only for the person who settled it,
 * within 10 minutes, and not once the payment is matched with the statement. The journal entry is then reversed
 * (reverseInvoicePaymentEntry) when one was written (`entryPosted`: settleIncomingPayment's accountingOk).
 */
export async function undoIncomingSettlement(
  orgId: string,
  opts: {
    incomingId:  string;
    invoiceId:   string;
    clientName:  string;
    entryPosted: boolean;
    /** Demo mode only: the invoice's balance before the payment */
    balanceBefore?: number;
  },
): Promise<IncomingSettlementUndo> {
  if (MOCK) {
    const row = mockStore().find(r => r.id === opts.incomingId) as (IncomingPayment & { mockBefore?: { invoiceId: string | null; detail: string | null } }) | undefined;
    if (!row || row.status !== 'matched') throw new Error(UNDO_ERRORS.payment_not_found);
    const before = row.mockBefore;
    Object.assign(row, { status: 'to_check', paymentId: null, matchedAt: undefined, invoiceId: before ? before.invoiceId : row.invoiceId, detail: before ? before.detail : null });
    delete row.mockBefore;
    return { invoiceStatus: 'pending', balance: opts.balanceBefore ?? row.amount, accountingOk: true };
  }
  const { data, error } = await supabase.rpc('undo_incoming_settlement', {
    p_org_id:      orgId,
    p_incoming_id: opts.incomingId,
  });
  if (error) throw new Error(UNDO_ERRORS[error.hint ?? ''] ?? error.message);
  const result = data as { invoice_status: Invoice['status']; balance: number | string; amount: number | string; date: string };

  let accountingOk = true;
  if (opts.entryPosted) {
    try {
      await reverseInvoicePaymentEntry(orgId, { invoiceId: opts.invoiceId, total: Number(result.amount), date: result.date, clientName: opts.clientName });
    } catch (err) {
      console.error('[reverseInvoicePaymentEntry] failed:', err);
      accountingOk = false;
    }
  }
  return { invoiceStatus: result.invoice_status, balance: Number(result.balance), accountingOk };
}

/** Demo mode: back to the rows of src/data.ts (tests). */
export function resetMockIncoming(): void { mockRows = null; }
