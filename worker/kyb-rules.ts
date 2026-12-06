// The automatic reading of a client's KYB documents: which values each kind of document gives, how they are
// cleaned, and when they need checking. Shared by the Worker (worker/kyb.ts) and the app (src/lib/kyb.ts
// re-exports them). Pure TypeScript with no runtime globals; its only import is the Coffre's rules
// (worker/vault-rules.ts, pure too), whose thresholds and IFU rule it reuses, so both type-check it.
//
// Values use the keys of client_documents.read_values (snake_case), the same as the database
// (supabase/migrations/20261211_kyb_reading.sql, kyb_field_keys()).
//
// PRIVACY: a RIB gives only the bank's name and the LAST 4 DIGITS of the account (account_last4). The full
// account number, IBAN or RIB key is never kept: the Worker asks the model for it and cuts it to its last 4
// digits before anything is written, logged or answered; the database refuses anything but 4 digits.

import { CONFIDENCE_MIN, isValidIfu, normaliseIfu, type FieldMeta } from './vault-rules';

export { CONFIDENCE_MIN, P_NULL_MAX, READING_STALE_MS, mayStartReading, readingIsStale } from './vault-rules';

/** The kinds of KYB documents that are read (client_documents.doc_type). */
export const KYB_READ_DOC_TYPES = ['rccm', 'statuts', 'ifu', 'asf', 'cnss', 'cnib', 'cnib-gerant', 'rib'] as const;
export type KybReadDocType = (typeof KYB_READ_DOC_TYPES)[number];

/** Every value a KYB reading can fill (keys of client_documents.read_values). */
export const KYB_FIELD_KEYS = [
  'denomination', 'forme_juridique', 'rccm_number', 'registered_on', 'siege',
  'capital', 'gerant',
  'ifu_number', 'regime', 'division_fiscale',
  'issued_on', 'valid_until',
  'full_name', 'id_number', 'expires_on',
  'bank_name', 'account_last4',
] as const;
export type KybFieldKey = (typeof KYB_FIELD_KEYS)[number];

/** The values read on each kind of document, in display order. */
export const KYB_FIELDS: Record<KybReadDocType, readonly KybFieldKey[]> = {
  rccm: ['denomination', 'forme_juridique', 'rccm_number', 'registered_on', 'siege'],
  statuts: ['capital', 'gerant'],
  ifu: ['ifu_number', 'regime', 'division_fiscale'],
  asf: ['issued_on', 'valid_until'],
  cnss: ['issued_on', 'valid_until'],
  cnib: ['full_name', 'id_number', 'expires_on'],
  'cnib-gerant': ['full_name', 'id_number', 'expires_on'],
  rib: ['bank_name', 'account_last4'],
};

/** ISO dates (YYYY-MM-DD). */
export const KYB_DATE_KEYS = ['registered_on', 'issued_on', 'valid_until', 'expires_on'] as const;
/** Whole F CFA. */
export const KYB_INTEGER_KEYS = ['capital'] as const;
/** The largest capital the database takes (kyb_clean_value: at most 15 digits); a larger one is not a capital. */
export const KYB_CAPITAL_MAX = 999_999_999_999_999;

export type KybValue = string | number | null;
export type KybValues = Partial<Record<KybFieldKey, KybValue>>;
/**
 * « Garder la fiche » (supabase/migrations/20261212_kyb_keep_record.sql): the client record's value a writer kept against
 * the value read, stamped by the database. Cleared with the value's metadata by a correction, a new reading or a new file.
 */
export interface KybKept {
  value: string;
  by?: string | null;
  by_name?: string | null;
  at?: string | null;
}
/** client_documents.read_fields[key]: who set the value, and how sure the model was (as documents.fields). */
export type KybFieldMeta = FieldMeta & { kept?: KybKept | null };
export type KybFieldMetas = Partial<Record<KybFieldKey, KybFieldMeta>>;
export type KybReadingStatus = 'read' | 'to_check' | 'unreadable';
/** client_documents.read_status */
export type KybReadStatus = 'pending' | 'reading' | 'read' | 'to_check' | 'unreadable' | 'failed';
export const KYB_READ_STATUSES: readonly KybReadStatus[] = ['pending', 'reading', 'read', 'to_check', 'unreadable', 'failed'];

export function isKybReadDocType(docType: string): docType is KybReadDocType {
  return (KYB_READ_DOC_TYPES as readonly string[]).includes(docType);
}

/** The keys a document of this type gives (none for a type that is not read). */
export function kybFieldKeys(docType: string): readonly KybFieldKey[] {
  return isKybReadDocType(docType) ? KYB_FIELDS[docType] : [];
}

const isDateKey = (k: KybFieldKey) => (KYB_DATE_KEYS as readonly string[]).includes(k);

// ---- normalisers -----------------------------------------------------------------------------------------------

/**
 * A UEMOA RIB (bank code of 5, branch code of 5, account of 12 digits, RIB key of 2), with or without its IBAN
 * prefix (« BF42 »), once spaces and separators are removed: group 1 is the account.
 */
const UEMOA_RIB = /^(?:[A-Z]{2}\d{2})?[A-Z0-9]{5}\d{5}(\d{12})\d{2}$/;

/**
 * The last 4 digits of an account number as read (« 0123 4567 8901 » → « 8901 »), or null when fewer than 4 digits
 * were read. The only part of a bank account that is ever kept. When the model returns the whole RIB or IBAN
 * (« BF042 01001 012345678901 23 », « BF42 BF04 2010 0101 2345 6789 0123 », « BF42BF04201001012345678901 23 »), the
 * account is taken from its place in the RIB, so the RIB key (its last 2 digits) is never mistaken for the account.
 */
export function normaliseLast4(raw: string): string | null {
  const rib = UEMOA_RIB.exec(raw.toUpperCase().replace(/[\s.\-/]/g, ''));
  if (rib) return rib[1]!.slice(-4);
  const groups = raw.match(/\d+/g) ?? [];
  // A last group of 2 digits is the RIB key only after a whole account (12 digits in the UEMOA): « 0123 4567 8901 23 »
  // drops it, « 0123456789 01 » (an account written in two groups) keeps it
  if (groups.length >= 2 && groups[groups.length - 1]!.length === 2 && groups.slice(0, -1).join('').length >= RIB_ACCOUNT_DIGITS) groups.pop();
  const digits = groups.join('');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** The digits of a UEMOA account number. */
const RIB_ACCOUNT_DIGITS = 12;

/**
 * Any digit. A bank's name never carries one (none of the banks of Burkina Faso has a digit in its name); a digit in it
 * may be part of the account number, of which only the last 4 digits are ever kept. The database applies the same rule
 * (kyb_clean_value).
 */
const BANK_NAME_DIGITS = /\p{Nd}+/gu;

/** Whether a bank's name, as typed or stored, carries no digit at all. */
export function isValidBankName(raw: string): boolean {
  return !/\p{Nd}/u.test(raw);
}

/**
 * A bank's name as typed (the editor, kybDraftValue), or null when empty or when it carries a digit: refused, never
 * cut (the user types it again).
 */
export function normaliseBankName(raw: string): string | null {
  const t = raw.trim();
  return t && isValidBankName(t) ? t : null;
}

/** Separators and punctuation left at either end of a bank's name once a digit run is cut out of it. */
const BANK_NAME_EDGES = /^[\s.,;:/#°º_–—-]+|[\s.,;:/#°º_–—-]+$/g;

/** The label of a number left at the end of a bank's name once the number is cut out (« Coris Bank N° »). */
const BANK_NAME_NUMBER_LABEL = /(?:\s+(?:n\s*[°º]|no\.?|num[ée]ro|compte|cpte|rib|iban)[\s.,;:/#°º_–—-]*)+$/i;

/**
 * A bank's name as READ by the model: every digit is cut out (« Coris Bank 0123 » → « Coris Bank », « Coris Bank N° 01 »
 * → « Coris Bank »: any digit may be part of the account number), then what it leaves at the ends; null when nothing is
 * left (« 0123 4567 8901 »).
 */
export function cleanReadBankName(raw: string): string | null {
  let t = raw.replace(/\s+/g, ' ').trim();
  if (!isValidBankName(t)) {
    t = ` ${t.replace(BANK_NAME_DIGITS, ' ').replace(/[([][\s.,;:/#°º_–—-]*[)\]]/g, ' ').replace(/\s+/g, ' ')}`
      .trimEnd().replace(BANK_NAME_NUMBER_LABEL, '').replace(BANK_NAME_EDGES, '').replace(/\s+/g, ' ').trim();
  }
  return t && isValidBankName(t) ? t : null;
}

/** An IFU as printed → « 00123456X » (as the Coffre), or null when nothing is left. */
export function normaliseKybIfu(raw: string): string | null {
  return normaliseIfu(raw) || null;
}

// BF-OUA-2019-B-1234, or the current OHADA shape with the court's number and a category of a letter and up to 2
// digits: BF-OUA-01-2019-B12-01234
const RCCM = /^BF\s*[-/.]?\s*([A-Z]{2,4})\s*[-/.]?\s*(?:(\d{2})\s*[-/.]?\s*)?(\d{4})\s*[-/.]?\s*([A-Z]\d{0,2})\s*[-/.]?\s*(\d{1,6})$/;

/**
 * « bf oua 2019 b 1234 », « BF-OUA-2019-B-1234 » → « BF-OUA-2019-B-1234 »; « BF OUA 01 2019 B12 01234 » →
 * « BF-OUA-01-2019-B12-01234 »; another shape is kept as printed.
 */
export function normaliseRccm(raw: string): string {
  const s = raw.toUpperCase().replace(/^\s*(RCCM|N°|NO|:|\s)+/, '').trim().replace(/\s+/g, ' ');
  const m = RCCM.exec(s);
  return m ? ['BF', m[1], m[2], m[3], m[4], m[5]].filter(Boolean).join('-') : s;
}

export function isValidRccm(raw: string): boolean {
  return RCCM.test(normaliseRccm(raw));
}

const fold = (raw: string) => raw.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, ' ').replace(/\s+/g, ' ').trim();

/** The legal forms, by their usual abbreviation. */
export const FORMES_JURIDIQUES = ['SARLU', 'SARL', 'SASU', 'SAS', 'SA', 'SNC', 'SCS', 'GIE', 'EI', 'SCOOPS'] as const;

/** « Société à responsabilité limitée », « S.A.R.L. » → « SARL »; another form is kept as printed. */
export function normaliseFormeJuridique(raw: string): string {
  const compact = raw.toUpperCase().replace(/[.\s-]/g, '');
  if ((FORMES_JURIDIQUES as readonly string[]).includes(compact)) return compact;
  const f = fold(raw);
  if (f.includes('responsabilite limitee')) return f.includes('unipersonnelle') ? 'SARLU' : 'SARL';
  if (f.includes('actions simplifiee')) return f.includes('unipersonnelle') ? 'SASU' : 'SAS';
  if (f.includes('societe anonyme')) return 'SA';
  if (f.includes('nom collectif')) return 'SNC';
  if (f.includes('commandite simple')) return 'SCS';
  if (f.includes('groupement d interet economique')) return 'GIE';
  if (f.includes('entreprise individuelle') || f.includes('etablissement individuel')) return 'EI';
  if (f.includes('cooperative')) return 'SCOOPS';
  return raw.trim().replace(/\s+/g, ' ');
}

/** The tax regimes of Burkina Faso, by their usual abbreviation. */
export const REGIMES = ['RNI', 'RSI', 'CME'] as const;

/** « Réel normal d’imposition », « R.N.I » → « RNI »; another regime is kept as printed. */
export function normaliseRegime(raw: string): string {
  const compact = raw.toUpperCase().replace(/[.\s-]/g, '');
  for (const r of REGIMES) if (compact === r || new RegExp(`(^|[^A-Z])${r}([^A-Z]|$)`).test(raw.toUpperCase())) return r;
  const f = fold(raw);
  if (f.includes('reel normal')) return 'RNI';
  if (f.includes('reel simplifie')) return 'RSI';
  if (f.includes('micro')) return 'CME';
  return raw.trim().replace(/\s+/g, ' ');
}

// ---- checks ----------------------------------------------------------------------------------------------------

/** The earliest plausible date of a registration, and of a certificate or an identity document. */
const MIN_REGISTERED = '1950-01-01';
const MIN_ISSUED = '2000-01-01';
/** A validity date further than this many years away is surely misread (a CNIB lasts 10 years). */
const MAX_VALIDITY_YEARS = 15;

const isIsoDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const plusYears = (isoDay: string, years: number) => `${Number(isoDay.slice(0, 4)) + years}${isoDay.slice(4, 10)}`;

/** The fields of this document whose read values contradict each other, the calendar or their format. */
export function kybCrossChecks(docType: string, values: KybValues, todayIso: string): KybFieldKey[] {
  const keys = kybFieldKeys(docType);
  const today = todayIso.slice(0, 10);
  const bad = new Set<KybFieldKey>();
  const v = (k: KybFieldKey) => (keys.includes(k) ? values[k] ?? null : null);
  const filled = (k: KybFieldKey) => { const x = v(k); return x !== null && x !== ''; };

  for (const k of keys) if (isDateKey(k) && filled(k) && !isIsoDay(v(k))) bad.add(k);
  const reg = v('registered_on');
  if (isIsoDay(reg) && (reg < MIN_REGISTERED || reg > today)) bad.add('registered_on');
  const issued = v('issued_on');
  if (isIsoDay(issued) && (issued < MIN_ISSUED || issued > today)) bad.add('issued_on');
  for (const k of ['valid_until', 'expires_on'] as const) {
    const until = v(k);
    if (!isIsoDay(until)) continue;
    if (until < MIN_ISSUED || until > plusYears(today, MAX_VALIDITY_YEARS)) bad.add(k);
    if (isIsoDay(issued) && until < issued) { bad.add(k); bad.add('issued_on'); }
  }
  const ifu = v('ifu_number');
  if (filled('ifu_number') && !(typeof ifu === 'string' && isValidIfu(ifu))) bad.add('ifu_number');
  const rccm = v('rccm_number');
  if (filled('rccm_number') && !(typeof rccm === 'string' && isValidRccm(rccm))) bad.add('rccm_number');
  const capital = v('capital');
  if (filled('capital') && !(typeof capital === 'number' && Number.isInteger(capital) && capital > 0)) bad.add('capital');
  const last4 = v('account_last4');
  if (filled('account_last4') && !(typeof last4 === 'string' && /^\d{4}$/.test(last4))) bad.add('account_last4');
  return keys.filter((k) => bad.has(k));
}

const isRead = (v: unknown) => v !== null && v !== undefined && v !== '';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The fields to show « à vérifier »: read by the model with a confidence under CONFIDENCE_MIN (or none), or caught
 * by a cross-check. A value the user corrected is never flagged again.
 */
export function kybNeedsCheck(docType: string, values: KybValues, fields: KybFieldMetas, todayIso: string): KybFieldKey[] {
  const keys = kybFieldKeys(docType);
  const flagged = new Set<KybFieldKey>(kybCrossChecks(docType, values, todayIso));
  for (const k of keys) {
    const meta = fields[k];
    if (meta?.source === 'ocr' && isRead(values[k]) && !(isNum(meta.confidence) && meta.confidence >= CONFIDENCE_MIN)) flagged.add(k);
  }
  return keys.filter((k) => flagged.has(k) && fields[k]?.source !== 'user');
}

/** The outcome of a reading: nothing read at all, something to check, or read. */
export function kybReadingStatus(docType: string, values: KybValues, fields: KybFieldMetas, todayIso: string): KybReadingStatus {
  if (!kybFieldKeys(docType).some((k) => isRead(values[k]))) return 'unreadable';
  return kybNeedsCheck(docType, values, fields, todayIso).length > 0 ? 'to_check' : 'read';
}
