import { supabase } from '@/lib/supabase';
import { INITIAL_INVOICES, mockOwner } from '@/data';
import type { Invoice } from '@/lib/schemas';
import { cleanRichText, type RichDoc } from '@/lib/rich-text';
import { mockStampPath } from '@/lib/api/branding';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

export function dbToInvoice(row: Record<string, unknown>): Invoice {
  return {
    id:          String(row.id),
    subject:     String(row.subject ?? ''),
    client:      String(row.client_code),
    issued:      String(row.issued_at),
    due:         String(row.due_at),
    amount:      Number(row.amount),
    status:      row.status as Invoice['status'],
    discountPct: Number(row.discount_pct ?? 0),
    firstIssuedAt: row.first_issued_at ? String(row.first_issued_at) : undefined,
    number:      row.number ? String(row.number) : undefined,
    issuedByName: row.issued_by_name ? String(row.issued_by_name) : undefined,
    stampPath:   row.stamp_path ? String(row.stamp_path) : undefined,
    issueSnapshot: row.issue_snapshot && typeof row.issue_snapshot === 'object' ? row.issue_snapshot as Invoice['issueSnapshot'] : undefined,
    originalPrintedAt: row.original_printed_at ? String(row.original_printed_at) : undefined,
    ownerId:     row.owner_id ? String(row.owner_id) : undefined,
    ownerName:   row.owner_name ? String(row.owner_name) : undefined,
    notes:       cleanRichText(row.notes) ?? undefined,
    paymentTerms:  row.payment_terms ? String(row.payment_terms) : undefined,
    deliveryTerms: row.delivery_terms ? String(row.delivery_terms) : undefined,
  };
}

export { newDraftId } from '@/lib/invoice-number';

// Demo mode has no database: number issued invoices the same way, in memory
let mockSeq = 0;
const mockNumber = () => `FACT-${new Date().getUTCFullYear()}-${String(++mockSeq).padStart(4, '0')}`;

// Demo mode: the drafts put in the trash in this session (as mockTrash in documents.ts)
const mockTrashedInvoices = new Map<string, Invoice>();

export async function fetchInvoices(orgId: string): Promise<Invoice[]> {
  if (MOCK) return INITIAL_INVOICES.filter(i => !mockTrashedInvoices.has(i.id));
  const { data, error } = await supabase
    .from('invoices')
    .select('*')
    .eq('org_id', orgId)
    .order('issued_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(dbToInvoice);
}

/** One invoice as the caller may read it (RLS), or null: hidden, in the trash, or gone. */
export async function fetchInvoice(orgId: string, id: string): Promise<Invoice | null> {
  // Demo mode has no Realtime: a draft taken back comes from restoreInvoiceDraft itself
  if (MOCK) return mockTrashedInvoices.has(id) ? null : INITIAL_INVOICES.find(i => i.id === id) ?? null;
  const { data, error } = await supabase.from('invoices').select('*').eq('org_id', orgId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? dbToInvoice(data as Record<string, unknown>) : null;
}

export async function createInvoice(
  orgId: string,
  payload: Pick<Invoice, 'id' | 'subject' | 'client' | 'issued' | 'due' | 'amount' | 'status' | 'discountPct'> & Pick<Invoice, 'ownerId' | 'notes' | 'paymentTerms' | 'deliveryTerms'>,
): Promise<Invoice> {
  if (MOCK) return { ...payload, number: payload.status === 'draft' ? undefined : mockNumber(), ...mockOwner(payload.ownerId) };
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('invoices')
    .insert({
      id:           payload.id,
      org_id:       orgId,
      subject:      payload.subject,
      client_code:  payload.client,
      issued_at:    payload.issued,
      due_at:       payload.due,
      amount:       payload.amount,
      status:       payload.status,
      discount_pct: payload.discountPct ?? 0,
      ...(payload.notes ? { notes: payload.notes } : {}),
      ...(payload.paymentTerms ? { payment_terms: payload.paymentTerms } : {}),
      ...(payload.deliveryTerms ? { delivery_terms: payload.deliveryTerms } : {}),
      created_by:   user?.id ?? null,
      // The database makes the creator the owner unless this names another
      // member (an invoice made from a quote keeps the quote's owner)
      ...(payload.ownerId ? { owner_id: payload.ownerId } : {}),
    })
    .select()
    .single();
  if (error) throw error;
  return dbToInvoice(data as Record<string, unknown>);
}

/** Returns the invoice's first issue time and legal number, as the database set them. */
export async function updateInvoice(
  orgId: string, id: string,
  patch: Partial<Pick<Invoice, 'status' | 'subject' | 'client' | 'issued' | 'due' | 'amount' | 'discountPct'>> & { notes?: RichDoc | null;
    /** When issuing: print the company stamp (PRO-252). Sent only when true, so a database without the column still issues */
    stamped?: boolean },
  /** Only while the stored invoice is still a draft (the editor's saves): no row otherwise, and it throws */
  opts: { onlyDraft?: boolean } = {},
): Promise<{ firstIssuedAt?: string; number?: string; issuedByName?: string; issueSnapshot?: Invoice['issueSnapshot']; stampPath?: string }> {
  if (MOCK) return patch.status && patch.status !== 'draft' ? { number: mockNumber(), stampPath: patch.stamped ? mockStampPath() || undefined : undefined } : {};
  const dbPatch: Record<string, unknown> = {};
  if (patch.status      !== undefined) dbPatch.status       = patch.status;
  if (patch.subject     !== undefined) dbPatch.subject      = patch.subject;
  if (patch.client      !== undefined) dbPatch.client_code  = patch.client;
  if (patch.issued      !== undefined) dbPatch.issued_at    = patch.issued;
  if (patch.due         !== undefined) dbPatch.due_at       = patch.due;
  if (patch.amount      !== undefined) dbPatch.amount       = patch.amount;
  if (patch.discountPct !== undefined) dbPatch.discount_pct = patch.discountPct;
  if (patch.notes       !== undefined) dbPatch.notes        = patch.notes;
  if (patch.stamped) dbPatch.stamped = true;
  let query = supabase.from('invoices').update(dbPatch).eq('org_id', orgId).eq('id', id);
  if (opts.onlyDraft) query = query.eq('status', 'draft');
  const { data, error } = await query.select(`first_issued_at, number, issued_by_name, issue_snapshot${patch.stamped ? ', stamp_path' : ''}`).maybeSingle();
  if (error) throw error;
  // No row: the invoice was deleted meanwhile, or this user can't change it
  if (!data) throw new Error(`invoice ${id} not found or not writable`);
  const row = data as { first_issued_at?: string | null; number?: string | null; issued_by_name?: string | null; issue_snapshot?: unknown; stamp_path?: string | null };
  return {
    firstIssuedAt: row.first_issued_at ? String(row.first_issued_at) : undefined, number: row.number ?? undefined, issuedByName: row.issued_by_name ?? undefined,
    // Taken by the database at issue (PRO-144): the PDF right after needs it, before realtime brings it
    issueSnapshot: row.issue_snapshot && typeof row.issue_snapshot === 'object' ? row.issue_snapshot as Invoice['issueSnapshot'] : undefined,
    stampPath: row.stamp_path ?? undefined,
  };
}

/** The invoice's stored status and legal number, or null if it doesn't exist. */
export async function fetchInvoiceIssue(orgId: string, id: string): Promise<{ status: string; number?: string; firstIssuedAt?: string; issuedByName?: string } | null> {
  if (MOCK) return null;
  const { data, error } = await supabase.from('invoices').select('status, number, first_issued_at, issued_by_name').eq('org_id', orgId).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as { status: string; number?: string | null; first_issued_at?: string | null; issued_by_name?: string | null };
  return { status: row.status, number: row.number ?? undefined, firstIssuedAt: row.first_issued_at ?? undefined, issuedByName: row.issued_by_name ?? undefined };
}

/**
 * Puts a draft in the trash (trash_invoice_draft, 20261218): it disappears from every list and can
 * be taken back with restoreInvoiceDraft. Owners and admins; or whoever created the draft, in the
 * 10 minutes after. An issued invoice is refused (BL002): it is cancelled with a credit note. The
 * database's error is thrown as is (src/lib/invoice-trash.ts words it).
 */
export async function trashInvoiceDraft(orgId: string, invoice: Invoice): Promise<{ deletedAt: string }> {
  if (MOCK) {
    if (invoice.status !== 'draft' || invoice.number) throw Object.assign(new Error('issued_invoice_locked'), { code: 'BL002' });
    const deletedAt = new Date().toISOString();
    mockTrashedInvoices.set(invoice.id, { ...invoice });
    return { deletedAt };
  }
  const { data, error } = await supabase.rpc('trash_invoice_draft', { p_org_id: orgId, p_invoice_id: invoice.id });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row || String(row.org_id) !== orgId || !row.deleted_at) throw new Error('invoice_not_trashed');
  return { deletedAt: String(row.deleted_at) };
}

/** Takes a draft back from the trash, as it was (« Annuler »). */
export async function restoreInvoiceDraft(orgId: string, id: string): Promise<Invoice> {
  if (MOCK) {
    const inv = mockTrashedInvoices.get(id);
    if (!inv) throw Object.assign(new Error('invoice_not_found'), { code: 'P0002' });
    mockTrashedInvoices.delete(id);
    return { ...inv };
  }
  const { data, error } = await supabase.rpc('restore_invoice_draft', { p_org_id: orgId, p_invoice_id: id });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row || String(row.org_id) !== orgId || row.deleted_at) throw new Error('invoice_not_restored');
  return dbToInvoice(row);
}

// Demo mode: the invoices whose original PDF was produced in this session
const mockOriginals = new Set<string>();

/**
 * Whether the PDF about to be produced is the issued invoice's original (PRO-144): true the first
 * time only, for any member; every later PDF is a copy and prints « DUPLICATA ». The database decides
 * (claim_invoice_original), so two downloads at once can't both be the original.
 */
export async function claimInvoiceOriginal(orgId: string, invoiceId: string): Promise<boolean> {
  if (MOCK) {
    if (mockOriginals.has(invoiceId)) return false;
    mockOriginals.add(invoiceId);
    return true;
  }
  const { data, error } = await supabase.rpc('claim_invoice_original', { p_org_id: orgId, p_invoice_id: invoiceId });
  if (error) throw error;
  return data === true;
}

/**
 * Claims the original (see claimInvoiceOriginal) and notes in the app's state that the invoice now
 * has one, claimed here or by someone else: its next PDF goes straight to a copy.
 */
export async function claimOriginal(orgId: string, invoiceId: string, setInvoices: (update: (prev: Invoice[]) => Invoice[]) => void): Promise<boolean> {
  const claimed = await claimInvoiceOriginal(orgId, invoiceId);
  const at = new Date().toISOString();
  setInvoices(prev => prev.map(i => i.id === invoiceId ? { ...i, originalPrintedAt: i.originalPrintedAt ?? at } : i));
  return claimed;
}
