// The Coffre's reading rules (PRO-193), shared by the Worker (worker/documents.ts) and the app (src/lib/vault.ts
// re-exports them). Pure TypeScript with no imports and no runtime globals, so both type-check it.
//
// A value read on a document is « à vérifier » when its confidence is under CONFIDENCE_MIN, and counts as absent
// when the model thinks it is probably not on the document (p_null > P_NULL_MAX). Cross-checks between the read
// values flag the fields that disagree:
//   - HT + TVA = TTC (±1 F) when the three amounts were read
//   - TVA = 18 % of HT (±1 F) when both were read
//   - the date is not in the future and not before 2000
//   - the IFU is 8 digits and a letter once normalised
// Values use the database column names (snake_case) of public.documents.

export const CONFIDENCE_MIN = 0.8;
export const P_NULL_MAX = 0.5;
/** Burkina Faso's standard VAT rate. */
export const VAT_RATE = 0.18;
/** Tolerance of the amount checks, in F CFA (rounding on the document). */
export const AMOUNT_TOLERANCE = 1;

export const DOC_KINDS = ['recu', 'facture_fournisseur', 'releve', 'contrat', 'attestation', 'autre'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** The values a reading fills (columns of public.documents, keys of documents.fields). */
export const FIELD_KEYS = ['kind', 'doc_date', 'doc_number', 'supplier_name', 'supplier_ifu', 'amount_ht', 'amount_tva', 'amount_ttc'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];
export const AMOUNT_KEYS = ['amount_ht', 'amount_tva', 'amount_ttc'] as const;

export interface ReadValues {
  kind?: DocKind | null;
  /** ISO date YYYY-MM-DD */
  doc_date?: string | null;
  doc_number?: string | null;
  supplier_name?: string | null;
  supplier_ifu?: string | null;
  amount_ht?: number | null;
  amount_tva?: number | null;
  amount_ttc?: number | null;
}

/** documents.fields[key]: who set the value, and how sure the model was. */
export interface FieldMeta {
  source: 'ocr' | 'user';
  confidence?: number | null;
  p_null?: number | null;
  by?: string | null;
  by_name?: string | null;
  at?: string | null;
}
export type FieldMetas = Partial<Record<FieldKey, FieldMeta>>;

export type ReadingStatus = 'read' | 'to_check' | 'unreadable';

/** An IFU as written on documents (« IFU : 0012 3456 X », « 00123456-x ») → « 00123456X ». */
export function normaliseIfu(raw: string): string {
  return raw.toUpperCase().replace(/^\s*IFU\s*[:°N]*\s*/, '').replace(/[^0-9A-Z]/g, '');
}

export function isValidIfu(raw: string): boolean {
  return /^\d{8}[A-Z]$/.test(normaliseIfu(raw));
}

/** The model's answer for the kind of document (a code, or a French label) → one of DOC_KINDS. */
export function normaliseKind(raw: string): DocKind {
  const s = raw.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim().replace(/[\s-]+/g, '_');
  if ((DOC_KINDS as readonly string[]).includes(s)) return s as DocKind;
  if (s.includes('releve')) return 'releve';
  if (s.includes('facture')) return 'facture_fournisseur';
  if (s.includes('recu') || s.includes('ticket') || s.includes('quittance')) return 'recu';
  if (s.includes('contrat')) return 'contrat';
  if (s.includes('attestation') || s.includes('certificat')) return 'attestation';
  return 'autre';
}

const isNum = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** The fields whose read values contradict each other or the calendar. `todayIso` is YYYY-MM-DD. */
export function crossChecks(values: ReadValues, todayIso: string): FieldKey[] {
  const bad = new Set<FieldKey>();
  const { amount_ht: ht, amount_tva: tva, amount_ttc: ttc } = values;
  if (isNum(ht) && isNum(tva) && isNum(ttc) && Math.abs(ht + tva - ttc) > AMOUNT_TOLERANCE) {
    bad.add('amount_ht'); bad.add('amount_tva'); bad.add('amount_ttc');
  }
  if (isNum(ht) && isNum(tva) && Math.abs(ht * VAT_RATE - tva) > AMOUNT_TOLERANCE) bad.add('amount_tva');
  if (values.doc_date) {
    const d = values.doc_date.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < '2000-01-01' || d > todayIso.slice(0, 10)) bad.add('doc_date');
  }
  if (values.supplier_ifu && !isValidIfu(values.supplier_ifu)) bad.add('supplier_ifu');
  return FIELD_KEYS.filter((k) => bad.has(k));
}

const isRead = (v: unknown) => v !== null && v !== undefined && v !== '';

/**
 * The fields to show « à vérifier »: read by the model with a confidence under CONFIDENCE_MIN (or none), or caught
 * by a cross-check. A value the user corrected is never flagged again.
 */
export function needsCheck(values: ReadValues, fields: FieldMetas, todayIso: string): FieldKey[] {
  const flagged = new Set<FieldKey>(crossChecks(values, todayIso));
  for (const k of FIELD_KEYS) {
    const meta = fields[k];
    if (meta?.source === 'ocr' && isRead(values[k]) && !(isNum(meta.confidence) && meta.confidence >= CONFIDENCE_MIN)) flagged.add(k);
  }
  return FIELD_KEYS.filter((k) => flagged.has(k) && fields[k]?.source !== 'user');
}

/** The outcome of a reading: nothing useful (no amount, no date), something to check, or read. */
export function readingStatus(values: ReadValues, fields: FieldMetas, todayIso: string): ReadingStatus {
  if (!AMOUNT_KEYS.some((k) => isNum(values[k])) && !values.doc_date) return 'unreadable';
  return needsCheck(values, fields, todayIso).length > 0 ? 'to_check' : 'read';
}

/** A reading still « reading » after this long was cut short (the request died): it may start again. */
export const READING_STALE_MS = 3 * 60_000;

/**
 * Whether a document marked 'reading' at `readAt` has been stuck long enough to start again. The database always
 * stamps read_at with 'reading'; without one (a reading the app has just started), it is not stuck.
 */
export function readingIsStale(status: string, readAt: string | null | undefined, now = Date.now()): boolean {
  if (status !== 'reading' || !readAt) return false;
  const t = Date.parse(readAt);
  return !Number.isNaN(t) && now - t > READING_STALE_MS;
}

/** Whether a reading may start: the document is not read yet, or its reading is stuck (as apply_document_reading). */
export function mayStartReading(status: string, readAt: string | null | undefined, now = Date.now()): boolean {
  return status === 'pending' || status === 'failed' || status === 'unreadable' || readingIsStale(status, readAt, now);
}
