// Saving a quote from the invoice editor (PRO-185). As for invoice drafts
// (invoice-drafts.ts), a save is one database transaction (PRO-183,
// save_quote_draft): the quote and its lines are written together or not at
// all, under the quote's lock, and only while it can still be edited.

import { supabase } from '@/lib/supabase';
import { QuoteLockedError, createQuote, dbToQuote, nextQuoteId } from '@/lib/api/quotes';
import { lineRow } from '@/lib/api/line-items';
import { filledLines } from '@/lib/line-validation';
import type { LineItem, Quote } from '@/lib/schemas';
import type { RichDoc } from '@/lib/rich-text';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

export interface QuoteFields {
  client: string;
  subject: string;
  issued: string;
  /** Valid until */
  valid: string;
  discountPct: number;
  /** TTC of the lines, after discount and VAT */
  amount: number;
  /** Notes and conditions, already cleaned; null for none */
  notes: RichDoc | null;
  /** This quote's own terms (PRO-186); empty: those of Paramètres */
  paymentTerms?: string;
  deliveryTerms?: string;
}

/**
 * Creates the quote (no `id`, as a draft) or updates it, with its lines, in
 * one transaction. `status`: the quote's, kept as is. Throws QuoteLockedError
 * when it was invoiced, declined or expired meanwhile: nothing was written.
 */
export async function saveQuoteDraft(orgId: string, opts: { id?: string; status?: Quote['status']; fields: QuoteFields; lines: LineItem[] }): Promise<Quote> {
  const { fields } = opts;
  const subject = fields.subject.trim() || 'Devis sans titre';
  const lines = filledLines(opts.lines);
  const daysLeft = (new Date(fields.valid).getTime() - Date.now()) / 86_400_000;
  const base = { subject, client: fields.client, issued: fields.issued, valid: fields.valid, amount: fields.amount, discountPct: fields.discountPct, notes: fields.notes ?? undefined,
    paymentTerms: fields.paymentTerms?.trim() || undefined, deliveryTerms: fields.deliveryTerms?.trim() || undefined };
  const id = opts.id ?? await nextQuoteId(orgId);
  if (MOCK) {
    // Demo mode has no database
    if (!opts.id) return { ...(await createQuote(orgId, { id, ...base, status: 'draft' })), ...base };
    return { id, ...base, expSoon: daysLeft > 0 && daysLeft <= 14, status: opts.status ?? 'draft' };
  }
  const { data, error } = await supabase.rpc('save_quote_draft', {
    p_org_id: orgId,
    p_id: id,
    p_create: !opts.id,
    p_fields: { subject, client_code: fields.client, issued_at: fields.issued, valid_until: fields.valid, amount: fields.amount, discount_pct: fields.discountPct, notes: fields.notes, payment_terms: base.paymentTerms ?? null, delivery_terms: base.deliveryTerms ?? null },
    p_lines: lines.map(lineRow),
  });
  if (error) {
    if ((error as { hint?: string }).hint === 'quote_locked') throw new QuoteLockedError(id);
    throw error;
  }
  // As stored: its status (unchanged by a save), its « Responsable »
  return { ...dbToQuote(data as Record<string, unknown>), ...base };
}
