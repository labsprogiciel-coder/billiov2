// The Coffre (PRO-193): the organisation's documents in one place, read automatically.
// Pure logic for src/lib/api/documents.ts, src/lib/use-documents.ts and the Coffre page:
// no '@/lib/supabase' import here, so src/lib/tests/vault.test.ts can test it.
//
// The reading rules themselves (confidence threshold, cross-checks, IFU) live in worker/vault-rules.ts, shared with
// the Worker that runs the reading (worker/documents.ts), and are re-exported from here.

import type { ClientDocument } from '@/lib/kyb';
import {
  DOC_KINDS, FIELD_KEYS, VAT_RATE, mayStartReading, needsCheck, normaliseIfu, readingIsStale,
  type DocKind, type FieldKey, type FieldMeta, type FieldMetas, type ReadValues,
} from '../../worker/vault-rules';

export {
  AMOUNT_KEYS, AMOUNT_TOLERANCE, CONFIDENCE_MIN, DOC_KINDS, FIELD_KEYS, P_NULL_MAX, VAT_RATE,
  READING_STALE_MS, crossChecks, isValidIfu, needsCheck, normaliseIfu, normaliseKind, readingStatus,
} from '../../worker/vault-rules';
export type { DocKind, FieldKey, FieldMeta, FieldMetas, ReadValues, ReadingStatus } from '../../worker/vault-rules';

/** public.documents.read_status */
export type ReadStatus = 'pending' | 'reading' | 'read' | 'to_check' | 'unreadable' | 'failed';

/** The records a document can be linked to (columns of public.documents). */
export interface VaultLinks {
  clientCode?: string;
  invoiceId?: string;
  quoteId?: string;
  paymentId?: string;
  supplierBillId?: string;
  journalEntryId?: string;
}
export type LinkKey = keyof VaultLinks;
export const LINK_KEYS: LinkKey[] = ['clientCode', 'invoiceId', 'quoteId', 'paymentId', 'supplierBillId', 'journalEntryId'];
/** The database column of each link. */
export const LINK_COLUMN: Record<LinkKey, string> = {
  clientCode: 'client_code', invoiceId: 'invoice_id', quoteId: 'quote_id', paymentId: 'payment_id',
  supplierBillId: 'supplier_bill_id', journalEntryId: 'journal_entry_id',
};

export interface VaultDocument {
  id: string;
  kind: DocKind;
  title: string;
  fileName: string;
  filePath: string;
  mimeType: string;
  sizeBytes: number;
  docDate?: string;
  docNumber?: string;
  supplierName?: string;
  supplierIfu?: string;
  amountHt?: number;
  amountTva?: number;
  amountTtc?: number;
  /** Per value: read by the model (with its confidence) or corrected by someone. */
  fields: FieldMetas;
  readStatus: ReadStatus;
  readAt?: string;
  readError?: string;
  links: VaultLinks;
  uploadedBy?: string;
  uploadedByName?: string;
  uploadedAt: string;
  /** 'kyb': a client's KYB file (client_documents), shown read-only. */
  source: 'vault' | 'kyb';
}

export const DOC_KIND_LABEL: Record<DocKind, string> = {
  recu: 'Reçu',
  facture_fournisseur: 'Facture fournisseur',
  releve: 'Relevé',
  contrat: 'Contrat',
  attestation: 'Attestation',
  autre: 'Autre',
};

export const FIELD_LABEL: Record<FieldKey, string> = {
  kind: 'Type',
  doc_date: 'Date',
  doc_number: 'Numéro',
  supplier_name: 'Fournisseur',
  supplier_ifu: 'IFU',
  amount_ht: 'Montant HT',
  amount_tva: 'TVA',
  amount_ttc: 'Montant TTC',
};

// ---- files -------------------------------------------------------------------------------------------------------

/** Same limits as the « documents » bucket (supabase/migrations/20261209_document_vault.sql). */
export const VAULT_MAX_BYTES = 10 * 1024 * 1024;
export const VAULT_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';

export function vaultFileError(file: { type: string; size: number }): string | null {
  if (!VAULT_ACCEPT.split(',').includes(file.type)) return 'Formats acceptés : PDF, JPG, PNG ou WebP.';
  if (file.size <= 0) return 'Le fichier est vide.';
  if (file.size > VAULT_MAX_BYTES) return 'Le fichier dépasse 10 Mo.';
  return null;
}

/** « Reçu été 2026 (1).PDF » → « Recu-ete-2026-1-.pdf »: a name Storage takes as a path segment. */
export function safeFileName(name: string): string {
  const clean = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '');
  return (clean || 'document').slice(-80);
}

/** The title shown for a new document: its file name without the extension. */
export function titleFromFileName(name: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,5}$/, '').trim() || name;
}

export const isImage = (mime: string) => mime.startsWith('image/');
export const isPdf = (mime: string) => mime === 'application/pdf';

// ---- values ------------------------------------------------------------------------------------------------------

/** The document's values under their column names (the shape the rules of worker/vault-rules.ts take). */
export function readValues(doc: VaultDocument): ReadValues {
  return {
    kind: doc.kind, doc_date: doc.docDate ?? null, doc_number: doc.docNumber ?? null,
    supplier_name: doc.supplierName ?? null, supplier_ifu: doc.supplierIfu ?? null,
    amount_ht: doc.amountHt ?? null, amount_tva: doc.amountTva ?? null, amount_ttc: doc.amountTtc ?? null,
  };
}

const PROP: Record<FieldKey, keyof VaultDocument> = {
  kind: 'kind', doc_date: 'docDate', doc_number: 'docNumber', supplier_name: 'supplierName',
  supplier_ifu: 'supplierIfu', amount_ht: 'amountHt', amount_tva: 'amountTva', amount_ttc: 'amountTtc',
};

export function fieldValue(doc: VaultDocument, key: FieldKey): string | number | undefined {
  const v = doc[PROP[key]];
  return typeof v === 'string' || typeof v === 'number' ? v : undefined;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

/** The fields of this document still « à vérifier » (read with a low confidence or failing a cross-check). */
export function fieldsToCheck(doc: VaultDocument, today = todayIso()): FieldKey[] {
  if (doc.source !== 'vault') return [];
  return needsCheck(readValues(doc), doc.fields, today);
}

/**
 * How to show a value: read by the model ('ocr', the violet AI style), read but to check ('ocr-check'),
 * entered or corrected by someone ('user', plain), or nothing ('empty').
 */
export function fieldState(doc: VaultDocument, key: FieldKey, today = todayIso()): 'ocr' | 'ocr-check' | 'user' | 'empty' {
  const v = fieldValue(doc, key);
  if (v === undefined || v === '' || (key === 'kind' && !doc.fields.kind)) return 'empty';
  const meta = doc.fields[key];
  if (meta?.source !== 'ocr') return 'user';
  return fieldsToCheck(doc, today).includes(key) ? 'ocr-check' : 'ocr';
}

/** Whether the document is linked to nothing (« non rattaché »). */
export function isUnlinked(doc: Pick<VaultDocument, 'links'>): boolean {
  return LINK_KEYS.every(k => !doc.links[k]);
}

/** A reading that never finished (the request died): shown as failed, and it may be started again. */
export function isStaleReading(doc: Pick<VaultDocument, 'readStatus' | 'readAt'>, now = Date.now()): boolean {
  return readingIsStale(doc.readStatus, doc.readAt, now);
}

/** Whether « Relancer la lecture » applies: not read yet, failed, unreadable, or a reading stuck for minutes. */
export function canReread(doc: Pick<VaultDocument, 'readStatus' | 'readAt' | 'source'>, now = Date.now()): boolean {
  return doc.source === 'vault' && mayStartReading(doc.readStatus, doc.readAt, now);
}

/** The « Lecture » column. */
export function readStateLabel(doc: VaultDocument, today = todayIso()): string {
  if (doc.source === 'kyb') return 'Dossier client';
  if (isStaleReading(doc)) return 'Échec de lecture';
  switch (doc.readStatus) {
    case 'pending': return 'Non lu';
    case 'reading': return 'Lecture…';
    case 'to_check': {
      const first = fieldsToCheck(doc, today)[0];
      return first ? `${FIELD_LABEL[first]} peu lisible : corrigez-le` : 'À vérifier';
    }
    case 'read': return isUnlinked(doc) ? 'Lu · non rattaché' : '✓ Lu';
    case 'unreadable': return 'Illisible · reprendre la photo';
    case 'failed': return 'Échec de lecture';
  }
}

/** Tone of the « Lecture » pill (StatusPill tones). */
export function readStateTone(doc: VaultDocument, today = todayIso()): 'late' | 'paid' | 'wait' | 'partial' | 'muted' {
  if (doc.source === 'kyb') return 'muted';
  if (isStaleReading(doc)) return 'late';
  switch (doc.readStatus) {
    case 'pending': return 'muted';
    case 'reading': return 'wait';
    case 'to_check': return fieldsToCheck(doc, today).length ? 'partial' : 'paid';
    case 'read': return isUnlinked(doc) ? 'partial' : 'paid';
    case 'unreadable': case 'failed': return 'late';
  }
}

/** A TTC amount split back into HT and TVA at `rate`, in whole F CFA (HT + TVA = TTC exactly). */
export function recomputeFromTtc(ttc: number, rate = VAT_RATE): { ht: number; tva: number } {
  const ht = Math.round(ttc / (1 + rate));
  return { ht, tva: Math.round(ttc) - ht };
}

/** The VAT rate a document's HT and TVA show: 18 % when that is what they say (±0.5 pt), else their own ratio. */
export function vatRateOf(doc: Pick<VaultDocument, 'amountHt' | 'amountTva'>): number {
  const { amountHt: ht, amountTva: tva } = doc;
  if (!ht || ht <= 0 || tva === undefined || tva < 0) return VAT_RATE;
  const r = tva / ht;
  return Math.abs(r - VAT_RATE) <= 0.005 ? VAT_RATE : r;
}

/** « 125 000 F », « 125.000 » → 125000; null when empty; an error message when it isn't an amount. */
export function parseAmount(raw: string): number | null | { error: string } {
  let s = raw.replace(/[\s\u00a0\u202f]/g, '').replace(/(FCFA|CFA|XOF|F)$/i, '');
  if (!s) return null;
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  else s = s.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return { error: 'Saisissez un montant en F CFA.' };
  return Math.round(Number(s));
}

export type FieldInput = { value: string | number | null } | { error: string };

/** What the user typed for `key` → the value to store (null clears it), or why it can't be taken. */
export function parseFieldInput(key: FieldKey, raw: string, today = todayIso()): FieldInput {
  const s = raw.trim();
  switch (key) {
    case 'kind':
      return (DOC_KINDS as readonly string[]).includes(s) ? { value: s } : { error: 'Choisissez un type de document.' };
    case 'doc_date':
      if (!s) return { value: null };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())) return { error: 'Saisissez une date valide.' };
      if (s > today) return { error: 'La date ne peut pas être dans le futur.' };
      return { value: s };
    case 'supplier_ifu':
      return { value: s ? normaliseIfu(s) || null : null };
    case 'amount_ht': case 'amount_tva': case 'amount_ttc': {
      const a = parseAmount(s);
      return typeof a === 'object' && a !== null ? a : { value: a };
    }
    default:
      return { value: s ? s.replace(/\s+/g, ' ').slice(0, 200) : null };
  }
}

/** The columns to write for a correction: read values and, when it closes the last check, read_status 'read'. */
export type DocumentPatch = Partial<ReadValues> & {
  title?: string;
  read_status?: 'read';
  client_code?: string | null;
  invoice_id?: string | null;
  quote_id?: string | null;
  payment_id?: string | null;
  supplier_bill_id?: string | null;
  journal_entry_id?: string | null;
};

/**
 * The patch for the user correcting `key` to `value`. Correcting the TTC of a document whose HT and TVA were read
 * splits it again at the same VAT rate (recomputeFromTtc). When every field « à vérifier » is then corrected, the
 * document becomes « lu » (the database allows exactly that change of read_status).
 */
export function correctionPatch(doc: VaultDocument, key: FieldKey, value: string | number | null, today = todayIso()): DocumentPatch {
  const patch: DocumentPatch = { [key]: value };
  if (key === 'amount_ttc' && typeof value === 'number' && doc.amountHt !== undefined && doc.amountTva !== undefined) {
    const { ht, tva } = recomputeFromTtc(value, vatRateOf(doc));
    patch.amount_ht = ht;
    patch.amount_tva = tva;
  }
  if (doc.readStatus === 'to_check') {
    const after = applyPatch(doc, patch, { source: 'user' });
    if (fieldsToCheck(after, today).length === 0) patch.read_status = 'read';
  }
  return patch;
}

/** `doc` with `patch` applied, each changed value stamped with `stamp` (what the database trigger does). */
export function applyPatch(doc: VaultDocument, patch: DocumentPatch, stamp: FieldMeta): VaultDocument {
  const next: VaultDocument = { ...doc, fields: { ...doc.fields }, links: { ...doc.links } };
  const rec = next as unknown as Record<string, unknown>;
  for (const key of FIELD_KEYS) {
    if (!(key in patch)) continue;
    const v = patch[key];
    const before = fieldValue(doc, key) ?? null;
    if (key === 'kind') next.kind = (v as DocKind | null) ?? 'autre';
    else rec[PROP[key]] = v ?? undefined;
    if ((v ?? null) !== before) next.fields[key] = stamp;
  }
  for (const k of LINK_KEYS) {
    const col = LINK_COLUMN[k] as keyof DocumentPatch;
    if (col in patch) next.links[k] = (patch[col] as string | null) ?? undefined;
  }
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.read_status === 'read' && doc.readStatus === 'to_check') next.readStatus = 'read';
  return next;
}

// ---- KYB files ---------------------------------------------------------------------------------------------------

function mimeOf(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  return 'application/octet-stream';
}

/** A client's KYB file (client_documents, bucket « kyb »), as a read-only row of the Coffre. */
export function kybToVault(d: ClientDocument, kybLabel: string): VaultDocument {
  return {
    id: `kyb:${d.id}`, kind: 'attestation', title: kybLabel, fileName: d.fileName, filePath: d.filePath,
    mimeType: mimeOf(d.fileName || d.filePath), sizeBytes: 0,
    docDate: d.issuedOn, fields: {}, readStatus: 'read',
    links: { clientCode: d.clientCode },
    uploadedByName: d.uploadedByName, uploadedAt: d.uploadedAt ?? '',
    source: 'kyb',
  };
}

// ---- matching ----------------------------------------------------------------------------------------------------

export interface MatchContext {
  invoices: { id: string; number?: string; client: string }[];
  clients: { code: string; name: string; ifu?: string }[];
  supplierBills: { id: string; piece: string; htAmount: number; tvaAmount: number }[];
}

export interface VaultLink { key: LinkKey; id: string }

/** « SARL Ets. Kaboré & Fils » → « kabore fils »: lower case, no accents, punctuation or legal form. */
export function normaliseName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(w => w && !['sarl', 'sa', 'sas', 'suarl', 'ets', 'etablissements', 'gie', 'et', 'cie'].includes(w))
    .join(' ');
}

/** « FA-2026/0012 », « fa 2026 0012 » → « FA20260012 ». */
export const normalisePiece = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, '');

const only = <T>(xs: T[]): T | null => (xs.length === 1 ? xs[0]! : null);

/**
 * The record a freshly read document belongs to, when exactly one candidate fits (never a guess between several):
 *   1. a supplier bill whose piece is the document's number (and whose HT + TVA is the TTC read, ±1 F);
 *   2. one of our invoices whose number (or legacy id) is the document's number;
 *   3. a client whose IFU is the IFU read, else whose name is the name read.
 */
export function matchDocument(doc: VaultDocument, ctx: MatchContext): VaultLink | null {
  if (doc.source !== 'vault') return null;
  const num = doc.docNumber ? normalisePiece(doc.docNumber) : '';
  if (num) {
    const bill = only(ctx.supplierBills.filter(b =>
      normalisePiece(b.piece) === num
      && (doc.amountTtc === undefined || Math.abs(b.htAmount + b.tvaAmount - doc.amountTtc) <= 1)));
    if (bill) return { key: 'supplierBillId', id: bill.id };
    const inv = only(ctx.invoices.filter(i => normalisePiece(i.number ?? i.id) === num));
    if (inv) return { key: 'invoiceId', id: inv.id };
  }
  const ifu = doc.supplierIfu ? normaliseIfu(doc.supplierIfu) : '';
  if (ifu) {
    const c = only(ctx.clients.filter(c => c.ifu && normaliseIfu(c.ifu) === ifu));
    if (c) return { key: 'clientCode', id: c.code };
  }
  const name = doc.supplierName ? normaliseName(doc.supplierName) : '';
  if (name) {
    const c = only(ctx.clients.filter(c => normaliseName(c.name) === name));
    if (c) return { key: 'clientCode', id: c.code };
  }
  return null;
}

/** The patch that sets one link. */
export function linkPatch(link: VaultLink): DocumentPatch {
  return { [LINK_COLUMN[link.key]]: link.id } as DocumentPatch;
}

export interface LinkLabelContext {
  clients: Record<string, { name: string }>;
  invoices: { id: string; number?: string }[];
  supplierBills: { id: string; piece: string; supplier: string }[];
}

/** How a link reads in « Rattaché à »: « Facture FACT-2026-0004 », the client's name… */
export function linkLabel(key: LinkKey, id: string, ctx: LinkLabelContext): string {
  switch (key) {
    case 'clientCode': return ctx.clients[id]?.name ?? id;
    case 'invoiceId': { const i = ctx.invoices.find(x => x.id === id); return `Facture ${i?.number ?? id}`; }
    case 'quoteId': return `Devis ${id}`;
    case 'paymentId': return `Paiement ${id}`;
    case 'supplierBillId': {
      const b = ctx.supplierBills.find(x => x.id === id);
      return b ? `Facture fournisseur ${b.piece} · ${b.supplier}` : 'Facture fournisseur';
    }
    case 'journalEntryId': return 'Écriture comptable';
  }
}

/** The document's links, in the order of LINK_KEYS. */
export function docLinks(doc: Pick<VaultDocument, 'links'>): VaultLink[] {
  return LINK_KEYS.flatMap(key => (doc.links[key] ? [{ key, id: doc.links[key]! }] : []));
}

// ---- a client's documents (the « Documents » section of the client record) ----------------------------------------

/**
 * The Coffre's documents of one client: those linked to the client, to one of its invoices or to one of its
 * quotes, and its KYB files (read-only). Newest first: by the document's date, else the day it was added.
 */
export function clientVaultDocuments(
  docs: VaultDocument[], clientCode: string, invoiceIds: Iterable<string>, quoteIds: Iterable<string>,
): VaultDocument[] {
  if (!clientCode) return [];
  const inv = new Set(invoiceIds);
  const quo = new Set(quoteIds);
  const day = (d: VaultDocument) => d.docDate ?? d.uploadedAt.slice(0, 10);
  return docs
    .filter(d => d.links.clientCode === clientCode
      || (!!d.links.invoiceId && inv.has(d.links.invoiceId))
      || (!!d.links.quoteId && quo.has(d.links.quoteId)))
    .sort((a, b) => day(b).localeCompare(day(a)) || b.uploadedAt.localeCompare(a.uploadedAt));
}

/** How a document of the client record is tied to the client: its KYB file, directly, or via an invoice or quote. */
export type ClientDocVia = { key: 'kyb' } | { key: 'clientCode' } | { key: 'invoiceId'; id: string } | { key: 'quoteId'; id: string };

export function clientDocVia(doc: VaultDocument, clientCode: string): ClientDocVia {
  if (doc.source === 'kyb') return { key: 'kyb' };
  if (doc.links.clientCode === clientCode) return { key: 'clientCode' };
  if (doc.links.invoiceId) return { key: 'invoiceId', id: doc.links.invoiceId };
  if (doc.links.quoteId) return { key: 'quoteId', id: doc.links.quoteId };
  return { key: 'clientCode' };
}

/**
 * The pill of a document in the client record: « À vérifier » when values read need checking, the reading state
 * when it isn't read (« Lecture… », « Échec de lecture »…), else nothing.
 */
export function clientDocState(doc: VaultDocument, today = todayIso()): { label: string; tone: ReturnType<typeof readStateTone> } | null {
  if (doc.source !== 'vault') return null;
  if (fieldsToCheck(doc, today).length) return { label: 'À vérifier', tone: 'partial' };
  if (doc.readStatus === 'read' || doc.readStatus === 'to_check') return null;
  return { label: readStateLabel(doc, today), tone: readStateTone(doc, today) };
}

/** The link columns a new document is inserted with (an import from a record is linked to it from the start). */
export function insertLinks(link?: VaultLink): Partial<Record<string, string>> {
  return link ? { [LINK_COLUMN[link.key]]: link.id } : {};
}

/**
 * The link to set once a document is read: none when it was imported for a given record (it is linked already,
 * never guessed), else the one record it clearly belongs to when it is still unlinked (matchDocument).
 */
export function linkAfterReading(read: VaultDocument, ctx: MatchContext, imported?: VaultLink): VaultLink | null {
  if (imported || !isUnlinked(read)) return null;
  return matchDocument(read, ctx);
}

// ---- database refusals, in words a user understands ------------------------------------------------------------

/** The French message for a refusal raised by the documents table's checks, or null for any other error. */
export const DOCUMENT_REFUSALS: Record<string, string> = {
  document_link_not_visible: 'Vous ne pouvez pas rattacher ce document à cet élément : il ne fait pas partie de vos dossiers.',
  document_link_other_org: 'Cet élément est introuvable dans votre entreprise : le rattachement n’a pas été enregistré.',
  document_file_not_yours: 'Ce fichier n’a pas été déposé par vous : le document n’a pas été enregistré.',
};

export function documentRefusal(err: unknown): string | null {
  const message = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
  return DOCUMENT_REFUSALS[message.trim()] ?? null;
}
