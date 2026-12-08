// « Supprimer » a draft invoice, with « Annuler » (supabase/migrations/20261218_invoice_draft_trash.sql):
// the words of its green lines and of its refusals, and how the app's list of invoices follows the
// trash in real time. Pure, so it is tested without the page.

import { fmt } from '@/data';
import { isIssuedLockedError } from '@/lib/invoice-number';
import { dbToInvoice } from '@/lib/api/invoices';
import type { Invoice } from '@/lib/schemas';

const NBSP = ' ';

function codeOf(err: unknown): string {
  return err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
}
function messageOf(err: unknown): string {
  return err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
}

/** Why a draft could not be put in the trash, for the error message or the « Annuler » line. */
export function trashRefusal(err: unknown): string {
  const msg = messageOf(err);
  if (msg.includes('invoice_has_entries')) return `Cette facture a des paiements ou des écritures${NBSP}: elle ne peut pas être supprimée.`;
  if (isIssuedLockedError(err)) return 'Une facture émise ne peut pas être supprimée. Annulez-la avec un avoir.';
  // An observer, or an organisation suspended (20261206): nobody there deletes anything
  if (msg.includes('invoice_trash_read_only')) return `Accès en lecture seule${NBSP}: ce brouillon ne peut pas être supprimé.`;
  if (msg.includes('invoice_trash_not_allowed') || codeOf(err) === '42501') return 'Seuls les administrateurs suppriment les brouillons des autres.';
  if (msg.includes('invoice_not_found') || codeOf(err) === 'P0002') return 'Ce brouillon n’existe plus.';
  return 'Le brouillon n’a pas pu être supprimé. Réessayez.';
}

/** Why « Annuler » could not take the draft back. */
export function restoreRefusal(err: unknown): string {
  if (messageOf(err).includes('invoice_not_found') || codeOf(err) === 'P0002') return 'Ce brouillon ne peut plus être rétabli.';
  return 'Le brouillon n’a pas pu être rétabli. Réessayez.';
}

/** The green line of a draft just put in the trash. */
export function trashedLine(clientName: string, amount: number): { text: string; sub: string } {
  return { text: 'Brouillon supprimé', sub: `${clientName} · ${fmt(amount)}${NBSP}F${NBSP}CFA` };
}

/** The green line of the draft « Dupliquer » just made. */
export function duplicatedLine(sourceRef: string): { text: string; sub: string } {
  return { text: 'Brouillon créé', sub: `copie de ${sourceRef}` };
}

/** The green line of an invoice just issued: no « Annuler », its legal number stays. */
export function issuedLine(number: string): { text: string; sub: string } {
  return { text: `Facture ${number} émise`, sub: `Numéro légal attribué${NBSP}: elle ne peut plus être supprimée` };
}

/**
 * The invoices after a realtime « postgres_changes » event. A draft put in the trash is an UPDATE
 * with deleted_at: it leaves the list (if the event comes at all: RLS hides a trashed row, so it
 * usually doesn't, and applyInvoiceTrash does it). An UPDATE for an invoice the list doesn't have
 * changes nothing: it may be a late save of a draft just put in the trash. A draft taken back
 * elsewhere comes in through the broadcast (readTrashBroadcast). `trashed`: the drafts a broadcast said are in the
 * trash, whose INSERT or UPDATE may still come after it (two Realtime paths, in no set order).
 */
export function applyInvoiceRealtime(
  prev: Invoice[], eventType: string, row: Record<string, unknown> | null | undefined, old?: Record<string, unknown> | null,
  trashed?: ReadonlySet<string>,
): Invoice[] {
  if (eventType === 'DELETE') {
    const id = old?.id;
    return id === undefined || !prev.some(x => x.id === id) ? prev : prev.filter(x => x.id !== id);
  }
  if (!row || row.id === undefined || (eventType !== 'INSERT' && eventType !== 'UPDATE')) return prev;
  const id = String(row.id);
  if (row.deleted_at) return prev.some(x => x.id === id) ? prev.filter(x => x.id !== id) : prev;
  // Not brought back by a late event; nor taken out of a list that put it back itself (« Annuler »)
  if (trashed?.has(id)) return prev;
  if (eventType === 'INSERT') return prev.some(x => x.id === id) ? prev : [dbToInvoice(row), ...prev];
  return prev.some(x => x.id === id) ? prev.map(x => x.id === id ? dbToInvoice(row) : x) : prev;
}

/** The Realtime topics on which the trash of an organisation's drafts is told (20261218). */
export function invoiceTrashTopics(orgId: string, userId: string): string[] {
  return [`invoices:${orgId}`, `invoices:${orgId}:${userId}`];
}

/** What an « invoice_trash » broadcast says ({ id, deleted_at }): a draft put in the trash, or taken back. */
export function readTrashBroadcast(payload: unknown): { id: string; trashed: boolean } | null {
  const p = payload && typeof payload === 'object' ? payload as { id?: unknown; deleted_at?: unknown } : null;
  return p && typeof p.id === 'string' && p.id !== '' ? { id: p.id, trashed: Boolean(p.deleted_at) } : null;
}

/**
 * The invoices after an « invoice_trash » broadcast: a draft put in the trash leaves the list. One
 * taken back is read again by the caller, as RLS lets it, and added.
 */
export function applyInvoiceTrash(prev: Invoice[], payload: unknown): Invoice[] {
  const t = readTrashBroadcast(payload);
  return t?.trashed && prev.some(x => x.id === t.id) ? prev.filter(x => x.id !== t.id) : prev;
}
