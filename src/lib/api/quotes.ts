import { supabase } from '@/lib/supabase';
import { INITIAL_QUOTES, mockOwner } from '@/data';
import type { Quote } from '@/lib/schemas';
import { cleanRichText } from '@/lib/rich-text';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

export function dbToQuote(row: Record<string, unknown>): Quote {
  const validUntil = String(row.valid_until);
  const daysLeft   = (new Date(validUntil).getTime() - Date.now()) / 86_400_000;
  return {
    id:      String(row.id),
    subject: String(row.subject ?? ''),
    client:  String(row.client_code),
    issued:  String(row.issued_at),
    valid:   validUntil,
    expSoon: daysLeft > 0 && daysLeft <= 14,
    amount:  Number(row.amount),
    status:  (row.status ?? 'draft') as Quote['status'],
    invoiceId: row.invoice_id ? String(row.invoice_id) : undefined,
    discountPct: Number(row.discount_pct ?? 0),
    notes: cleanRichText(row.notes) ?? undefined,
    paymentTerms:  row.payment_terms ? String(row.payment_terms) : undefined,
    deliveryTerms: row.delivery_terms ? String(row.delivery_terms) : undefined,
    ownerId:     row.owner_id ? String(row.owner_id) : undefined,
    ownerName:   row.owner_name ? String(row.owner_name) : undefined,
  };
}

/** The quote was invoiced, declined or expired meanwhile: the editor's changes were not saved. */
export class QuoteLockedError extends Error {
  readonly quoteId: string;
  constructor(quoteId: string) { super(`quote ${quoteId} can no longer be edited`); this.name = 'QuoteLockedError'; this.quoteId = quoteId; }
}

export async function nextQuoteId(orgId: string): Promise<string> {
  if (MOCK) return 'QUO-' + String(Math.floor(Math.random() * 9000) + 1000);
  const { data, error } = await supabase.rpc('next_quote_number', { p_org_id: orgId });
  if (error) throw error;
  return 'QUO-' + String(data as number).padStart(4, '0');
}

export async function fetchQuotes(orgId: string): Promise<Quote[]> {
  if (MOCK) return [...INITIAL_QUOTES];
  const { data, error } = await supabase
    .from('quotes')
    .select('*')
    .eq('org_id', orgId)
    .order('issued_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(dbToQuote);
}

export async function createQuote(
  orgId: string,
  payload: Pick<Quote, 'id' | 'subject' | 'client' | 'issued' | 'valid' | 'amount' | 'status'> & Partial<Pick<Quote, 'discountPct' | 'notes'>>,
): Promise<Quote> {
  const daysLeft = (new Date(payload.valid).getTime() - Date.now()) / 86_400_000;
  const expSoon  = daysLeft > 0 && daysLeft <= 14;
  if (MOCK) return { ...payload, expSoon, ...mockOwner() };
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('quotes')
    .insert({
      id:          payload.id,
      org_id:      orgId,
      subject:     payload.subject,
      client_code: payload.client,
      issued_at:   payload.issued,
      valid_until: payload.valid,
      amount:      payload.amount,
      status:      payload.status,
      discount_pct: payload.discountPct ?? 0,
      notes:       payload.notes ?? null,
      created_by:  user?.id ?? null,
    })
    .select()
    .single();
  if (error) throw error;
  return dbToQuote(data as Record<string, unknown>);
}

export async function updateQuote(
  orgId: string,
  id: string,
  patch: Partial<Pick<Quote, 'status' | 'subject' | 'client' | 'issued' | 'valid' | 'amount' | 'discountPct'>> & { invoiceId?: string | null; notes?: Quote['notes'] | null },
  /** Only when the quote still links to this invoice (clearing a link that may have changed meanwhile) */
  opts: { onlyIfInvoiceId?: string; onlyEditable?: boolean } = {},
): Promise<void> {
  if (MOCK) return;
  const dbPatch: Record<string, unknown> = {};
  if (patch.status  !== undefined) dbPatch.status       = patch.status;
  if (patch.subject !== undefined) dbPatch.subject      = patch.subject;
  if (patch.client  !== undefined) dbPatch.client_code  = patch.client;
  if (patch.issued  !== undefined) dbPatch.issued_at    = patch.issued;
  if (patch.valid   !== undefined) dbPatch.valid_until  = patch.valid;
  if (patch.amount  !== undefined) dbPatch.amount       = patch.amount;
  if (patch.invoiceId !== undefined) dbPatch.invoice_id = patch.invoiceId;
  if (patch.discountPct !== undefined) dbPatch.discount_pct = patch.discountPct;
  if (patch.notes !== undefined) dbPatch.notes = patch.notes;
  let query = supabase.from('quotes').update(dbPatch).eq('org_id', orgId).eq('id', id);
  if (opts.onlyIfInvoiceId) query = query.eq('invoice_id', opts.onlyIfInvoiceId);
  if (opts.onlyEditable) {
    // Invoiced, declined or expired meanwhile: nothing is written, and the caller stops
    const { data, error } = await query.in('status', ['draft', 'sent', 'accepted']).select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new QuoteLockedError(id);
    return;
  }
  const { error } = await query;
  if (error) throw error;
}

export async function removeQuote(orgId: string, id: string): Promise<void> {
  if (MOCK) return;
  const { error } = await supabase.from('quotes').delete().eq('org_id', orgId).eq('id', id);
  if (error) throw error;
}

/** The quote's status changed meanwhile (invoiced, answered elsewhere) or this user may not change it: nothing was written. */
export class QuoteStatusChangedError extends Error {
  readonly quoteId: string;
  constructor(quoteId: string) {
    super('Ce devis a changé entre-temps. Rechargez la page.');
    this.name = 'QuoteStatusChangedError';
    this.quoteId = quoteId;
  }
}

/**
 * The client's answer (lot 3): sets the status only while it is still one of
 * `from`, so « Annuler » can't undo an invoicing done meanwhile. Throws
 * QuoteStatusChangedError when no row was written (status changed, or RLS
 * let nothing through: members only update their own quotes).
 */
export async function setQuoteStatus(orgId: string, id: string, status: Quote['status'], from: Quote['status'][]): Promise<void> {
  if (MOCK) return;
  const { data, error } = await supabase
    .from('quotes')
    .update({ status })
    .eq('org_id', orgId)
    .eq('id', id)
    .in('status', from)
    .select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new QuoteStatusChangedError(id);
}
