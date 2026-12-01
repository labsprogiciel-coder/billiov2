// Saving and issuing from the full-page editor (PRO-167). The draft and its
// lines are saved first, then the invoice is issued and the database gives the
// legal number, so a failure before that uses up no number.
//
// A save is one database transaction (PRO-183, save_invoice_draft): the draft
// and its lines are written together or not at all, under the invoice's lock,
// and only while it is still a draft. Two people saving at once can't mix
// their lines, and an invoice issued meanwhile keeps the lines it was issued with.

import { supabase } from '@/lib/supabase';
import { createInvoice, dbToInvoice, fetchInvoiceIssue, newDraftId, updateInvoice } from '@/lib/api/invoices';
import { lineRow } from '@/lib/api/line-items';
import { filledLines } from '@/lib/line-validation';
import type { Invoice, LineItem } from '@/lib/schemas';
import type { RichDoc } from '@/lib/rich-text';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

/** The draft was issued meanwhile (elsewhere): the editor's changes were not saved. */
export class DraftIssuedError extends Error {
  readonly invoiceId: string;
  constructor(invoiceId: string) { super(`invoice ${invoiceId} is no longer a draft`); this.name = 'DraftIssuedError'; this.invoiceId = invoiceId; }
}

export interface DraftFields {
  client: string;
  subject: string;
  issued: string;
  due: string;
  discountPct: number;
  /** TTC of the lines, after discount and VAT */
  amount: number;
  /** Notes and conditions, already cleaned; null for none */
  notes: RichDoc | null;
  /** This invoice's own terms (PRO-186); empty: those of Paramètres */
  paymentTerms?: string;
  deliveryTerms?: string;
}

/**
 * Creates the draft (no `id`) or updates it, with its lines, in one
 * transaction. Returns the draft as stored. Throws DraftIssuedError when the
 * invoice is no longer a draft: nothing was written.
 */
export async function saveInvoiceDraft(orgId: string, opts: {
  id?: string;
  fields: DraftFields;
  lines: LineItem[];
  /** For a new draft: who is « Responsable » (the database checks it), e.g. the quote's */
  ownerId?: string;
}): Promise<Invoice> {
  const { fields } = opts;
  const subject = fields.subject.trim() || 'Facture sans titre';
  const lines = filledLines(opts.lines);
  const id = opts.id ?? newDraftId();
  const draft: Invoice = { id, subject, client: fields.client, issued: fields.issued, due: fields.due, amount: fields.amount, status: 'draft', discountPct: fields.discountPct, notes: fields.notes ?? undefined,
    paymentTerms: fields.paymentTerms?.trim() || undefined, deliveryTerms: fields.deliveryTerms?.trim() || undefined };
  if (MOCK) {
    // Demo mode has no database: a new draft only gets its « Responsable »
    if (opts.id) return draft;
    const stored = await createInvoice(orgId, { ...draft, ownerId: opts.ownerId });
    return { ...draft, ownerId: stored.ownerId, ownerName: stored.ownerName };
  }
  const { data, error } = await supabase.rpc('save_invoice_draft', {
    p_org_id: orgId,
    p_id: id,
    p_create: !opts.id,
    p_fields: {
      subject, client_code: fields.client, issued_at: fields.issued, due_at: fields.due,
      amount: fields.amount, discount_pct: fields.discountPct, notes: fields.notes,
      payment_terms: draft.paymentTerms ?? null, delivery_terms: draft.deliveryTerms ?? null,
      ...(!opts.id && opts.ownerId ? { owner_id: opts.ownerId } : {}),
    },
    p_lines: lines.map(lineRow),
  });
  if (error) {
    if ((error as { hint?: string }).hint === 'not_a_draft') throw new DraftIssuedError(id);
    throw error;
  }
  const stored = dbToInvoice(data as Record<string, unknown>);
  return { ...draft, ownerId: stored.ownerId, ownerName: stored.ownerName };
}

/**
 * Issues a saved draft. When the response is lost, reads the invoice back:
 * an issue that committed keeps its number. Throws when it wasn't issued.
 */
export async function issueSavedDraft(orgId: string, id: string, amount: number, stamped = false): Promise<{ number?: string; firstIssuedAt?: string; issuedByName?: string; stampPath?: string }> {
  try {
    return await updateInvoice(orgId, id, { status: 'pending', amount, ...(stamped ? { stamped } : {}) });
  } catch (err) {
    const stored = await fetchInvoiceIssue(orgId, id).catch(() => null);
    if (!stored || stored.status === 'draft') throw err;
    return stored;
  }
}
