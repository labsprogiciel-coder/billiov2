// The Coffre's « Corbeille » (supabase/migrations/20261214_document_trash.sql): a deleted document stays
// there 15 days, from where an owner or admin restores it, then it is erased for good with its file.
// And the words of the green lines (src/components/ConfirmRow.tsx) after the Coffre's in-place actions:
// « Facture fournisseur CIMAF rattachée à AC-0057 · Rejoint « Traités » dans 8 s · Annuler »,
// « Reçu Shell déplacé dans la corbeille · Supprimé définitivement le 22/12 (dans 15 jours) · Annuler ».
// Pure, tested in src/lib/tests/vault-trash.test.ts.

import { DOC_KIND_LABEL, type DocKind, type VaultDocument } from '@/lib/vault';
import { shortDate } from '@/lib/vault-table';

/** Days a document stays in the trash (public.document_trash_days()). */
export const TRASH_DAYS = 15;

/** A document in the trash: when it was put there. */
export type TrashedDocument = VaultDocument & { deletedAt: string };

const DAY_MS = 86_400_000;
const localIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The day the document is erased for good (local date, YYYY-MM-DD). */
export function purgeDay(deletedAt: string): string {
  return localIso(new Date(new Date(deletedAt).getTime() + TRASH_DAYS * DAY_MS));
}

/** Whole days left before that day (0 on the day itself, never below). */
export function daysUntilPurge(deletedAt: string, now = new Date()): number {
  const day = new Date(`${purgeDay(deletedAt)}T00:00:00`);
  const today = new Date(`${localIso(now)}T00:00:00`);
  return Math.max(0, Math.round((day.getTime() - today.getTime()) / DAY_MS));
}

/** « Supprimé définitivement le 22/12 (dans 15 jours) »; `feminine`: « Supprimée ». */
export function purgeLine(deletedAt: string, now = new Date(), feminine = false): string {
  const left = daysUntilPurge(deletedAt, now);
  const when = left === 0 ? 'aujourd’hui' : `dans ${left}\u00a0jour${left > 1 ? 's' : ''}`;
  return `Supprimé${feminine ? 'e' : ''} définitivement le ${shortDate(purgeDay(deletedAt), localIso(now))} (${when})`;
}

const FEMININE: Partial<Record<DocKind, true>> = { facture_fournisseur: true, attestation: true };

/**
 * How a green line names a document, and whether its participle takes an « e »: « Facture fournisseur
 * CIMAF » (feminine) when the kind and the supplier are known, else « Document « Photo reçu Shell » ».
 */
export function docName(doc: Pick<VaultDocument, 'kind' | 'supplierName' | 'title' | 'fileName'>): { name: string; feminine: boolean } {
  if (doc.supplierName && doc.kind !== 'autre') {
    return { name: `${DOC_KIND_LABEL[doc.kind]} ${doc.supplierName}`, feminine: !!FEMININE[doc.kind] };
  }
  return { name: `Document «\u00a0${doc.title || doc.fileName}\u00a0»`, feminine: false };
}

export interface ConfirmWords { text: string; sub: string }

/** After « Supprimer »: the document went to the trash. */
export function trashConfirm(doc: VaultDocument, deletedAt: string, now = new Date()): ConfirmWords {
  const { name, feminine } = docName(doc);
  return { text: `${name} déplacé${feminine ? 'e' : ''} dans la corbeille`, sub: purgeLine(deletedAt, now, feminine) };
}

/** After « Restaurer »: the document is back in the Coffre. */
export function restoreConfirm(doc: VaultDocument): ConfirmWords {
  const { name, feminine } = docName(doc);
  return { text: `${name} restauré${feminine ? 'e' : ''}`, sub: 'De retour dans le Coffre' };
}

/**
 * After a pick in « Rattacher à… »: « … rattachée à AC-0057 · Rejoint « Traités » dans 8 s », or, when a
 * value still has to be checked, it stays in « À traiter ».
 */
export function linkConfirm(doc: VaultDocument, target: string, stillToCheck: boolean): ConfirmWords {
  const { name, feminine } = docName(doc);
  return {
    text: `${name} rattaché${feminine ? 'e' : ''} à ${target}`,
    sub: stillToCheck ? 'Reste dans «\u00a0À traiter\u00a0» : une valeur est à vérifier' : 'Rejoint «\u00a0Traités\u00a0» dans 8\u00a0s',
  };
}

/** The French message for a refusal of the trash functions, or null for any other error. */
export const TRASH_REFUSALS: Record<string, string> = {
  document_trash_admins_only: 'Seuls les administrateurs peuvent supprimer un document.',
  document_not_found: 'Ce document est introuvable : il a peut-être déjà été supprimé.',
  document_purge_not_allowed: 'Seuls les administrateurs peuvent vider la corbeille.',
};

export function trashRefusal(err: unknown): string | null {
  const message = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
  return TRASH_REFUSALS[message.trim()] ?? null;
}
