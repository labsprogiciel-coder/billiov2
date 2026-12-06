// The KYB pieces of a client record and the values read on them (worker/kyb.ts): how a piece is named, the state of its
// reading, which values are shown and how, and how the IFU and the RCCM compare. Pure: src/lib/client-facts.ts merges
// these values with the client's record, src/components/contacts/KybPieces.tsx lists the pieces.

import {
  documentsToRequest, kybValueLabel, isValidRccm, normaliseBankName, normaliseKybIfu, normaliseRccm,
  type ClientDocument, type KybFieldKey, type KybItem, type KybValue,
} from '@/lib/kyb';

/**
 * How each piece is named: in a list (`name`), on a chip (`short`, « ✓ RCCM »), after « sur » (`the`, « l’extrait
 * RCCM »), and how its participles agree (« vérifiée », « vérifiés »).
 */
interface PieceWords { name: string; short: string; the: string; fem: boolean; plural: boolean }

const PIECE: Record<string, PieceWords> = {
  rccm: { name: 'Extrait RCCM', short: 'RCCM', the: 'l’extrait RCCM', fem: false, plural: false },
  statuts: { name: 'Statuts', short: 'Statuts', the: 'les statuts', fem: false, plural: true },
  ifu: { name: 'Attestation IFU', short: 'IFU', the: 'l’attestation IFU', fem: true, plural: false },
  asf: { name: 'ASF', short: 'ASF', the: 'l’ASF', fem: true, plural: false },
  cnss: { name: 'Attestation CNSS', short: 'CNSS', the: 'l’attestation CNSS', fem: true, plural: false },
  'cnib-gerant': { name: 'CNIB du gérant', short: 'CNIB', the: 'la CNIB du gérant', fem: true, plural: false },
  cnib: { name: 'CNIB ou passeport', short: 'CNIB', the: 'la pièce d’identité', fem: true, plural: false },
  rib: { name: 'RIB', short: 'RIB', the: 'le RIB', fem: false, plural: false },
};

export function kybPiece(key: string, label = key): PieceWords {
  return PIECE[key] ?? { name: label, short: label, the: label, fem: false, plural: false };
}

/** « L’extrait RCCM indique », « Les statuts indiquent ». */
export function kybPieceSays(key: string, label?: string): string {
  const p = kybPiece(key, label);
  return `${p.the.charAt(0).toUpperCase()}${p.the.slice(1)} ${p.plural ? 'indiquent' : 'indique'}`;
}

/** « vérifié » agreeing with the pieces it describes. */
function agree(base: string, items: KybItem[]): string {
  const ps = items.map(i => kybPiece(i.doc.key, i.doc.label));
  const fem = ps.every(p => p.fem);
  const plural = ps.length > 1 || ps.some(p => p.plural);
  return `${base}${fem ? 'e' : ''}${plural ? 's' : ''}`;
}

const dateLabel = (iso: string) => kybValueLabel('valid_until', iso);

/** read_error of a file too large to be read (worker/kyb.ts, CLAIRIC_MAX_BYTES): kept, but never read. */
export const KYB_TOO_LARGE_TO_READ = 'too_large_to_read';

/** How long a reading may take: after this, a piece still « pending » or « reading » is not being read any more. */
export const KYB_READING_WINDOW_MS = 3 * 60_000;

/**
 * A reading under way: « pending » or « reading » since less than the window, counted from the latest of its upload,
 * the start of its reading (server times) and `localStart` (this browser's clock, when this page started it). An
 * old « pending » row never read, or a reading whose worker died, is not under way.
 */
export function readingUnderWay(
  d: Pick<ClientDocument, 'readStatus' | 'uploadedAt' | 'readAt'>, now = Date.now(), localStart?: number,
): boolean {
  if (d.readStatus !== 'pending' && d.readStatus !== 'reading') return false;
  const times = [d.uploadedAt, d.readAt].map(t => (t ? Date.parse(t) : NaN));
  if (localStart !== undefined) times.push(localStart);
  const at = Math.max(...times.filter(Number.isFinite));
  return Number.isFinite(at) && now - at < KYB_READING_WINDOW_MS;
}

/** Whether a stored piece is being read right now (the hook's view, which knows the readings this page started). */
export type KybReadingLive = (d: ClientDocument) => boolean;

/** The state of a piece's reading while it is not done, or null once it is (read, to check). */
function readingKey(s: ClientDocument, live: KybReadingLive): string | null {
  if (s.readStatus === 'pending' || s.readStatus === 'reading') {
    if (live(s)) return 'reading';
    return s.readStatus === 'pending' ? 'notread' : 'stopped';
  }
  // A file over the reading's size limit: reading it again would fail again
  if (s.readStatus === 'failed') return s.readError === KYB_TOO_LARGE_TO_READ ? 'toolarge' : 'failed';
  if (s.readStatus === 'unreadable') return 'unreadable';
  return null;
}

const READING_TEXT: Record<string, (item: KybItem) => string> = {
  reading: () => 'lecture en cours…',
  notread: item => `pas encore ${agree('lu', [item])}`,
  stopped: () => 'lecture interrompue',
  failed: () => 'lecture échouée',
  toolarge: () => 'trop lourd pour la lecture automatique (4 Mo max)',
  unreadable: () => 'lecture impossible',
};

/** The reading failed, stopped or never started: writers can start it again. */
const REREADABLE = ['failed', 'notread', 'stopped', 'unreadable'];

/** Where the reading of a stored piece stands while it is not done (« lecture échouée »), or null once it is. */
export function kybReadingNote(
  item: KybItem, live: KybReadingLive = d => readingUnderWay(d),
): { text: string; rereadable: boolean } | null {
  if (!item.stored) return null;
  const key = readingKey(item.stored, live);
  return key ? { text: READING_TEXT[key]!(item), rereadable: REREADABLE.includes(key) } : null;
}

/** The stored pieces whose reading failed, stopped or never started: « Relancer » on the status line starts them again. */
export function kybRereadable(items: KybItem[], live: KybReadingLive = d => readingUnderWay(d)): ClientDocument[] {
  return items.flatMap(i => (i.stored && REREADABLE.includes(readingKey(i.stored, live) ?? '') ? [i.stored] : []));
}

/**
 * Where the readings of the pieces stand, for the status line of « Pièces KYB » (seen without opening the list):
 * « 1 lecture en cours », « Lecture à relancer : Extrait RCCM », « Trop lourd pour la lecture : Statuts ».
 */
export function kybReadingLine(items: KybItem[], live: KybReadingLive = d => readingUnderWay(d)): string[] {
  const by = (keys: string[]) => items.filter(i => { const k = i.stored ? readingKey(i.stored, live) : null; return !!k && keys.includes(k); });
  const reading = by(['reading']).length;
  const again = by(REREADABLE).map(i => i.doc.label);
  const heavy = by(['toolarge']).map(i => i.doc.label);
  return [
    ...(reading ? [`${reading} lecture${reading > 1 ? 's' : ''} en cours`] : []),
    ...(again.length ? [`Lecture à relancer : ${again.join(', ')}`] : []),
    ...(heavy.length ? [`Trop lourd pour la lecture : ${heavy.join(', ')}`] : []),
  ];
}

/** A value as shown; an account never shows more than its last 4 digits, whatever was stored. */
export function kybShownValue(key: KybFieldKey, value: ClientDocument['readValues'][KybFieldKey]): string {
  if (key === 'account_last4') {
    const digits = String(value ?? '').replace(/\D/g, '').slice(-4);
    return digits ? `•••• ${digits}` : '';
  }
  return kybValueLabel(key, value ?? undefined);
}

/** Whether the reading of a stored piece is done, so its values can be shown and checked. */
export const readDone = (d: ClientDocument) => d.readStatus === 'read' || d.readStatus === 'to_check';

/**
 * Whether a value of a stored piece is shown: once its reading is done, or whatever the reading's state when a user
 * set it (a value typed on an « unreadable » piece, or kept while the piece is read again).
 */
export const valueShown = (d: ClientDocument, key: KybFieldKey) => readDone(d) || d.readFields[key]?.source === 'user';

/** How a piece's validity reads (« Situation fiscale : À jour · jusqu’au 01/02/2027 »), from the piece's own dates. */
export function kybValidity(item: KybItem): { value: string; tone: 'plain' | 'ok' | 'warn' | 'late' } {
  const until = item.validUntil ? dateLabel(item.validUntil) : '';
  switch (item.state) {
    case 'expired': return { value: until ? `Expirée le ${until}` : 'Expirée', tone: 'late' };
    case 'rejected': return { value: 'Pièce refusée', tone: 'late' };
    case 'expiring': return { value: `Expire le ${until}`, tone: 'warn' };
    case 'verified': return { value: until ? `À jour · jusqu’au ${until}` : 'À jour', tone: 'ok' };
    // Not checked yet: say nothing of the situation, only the date read if any
    default: return until ? { value: `Jusqu’au ${until}`, tone: 'plain' } : { value: 'Date inconnue', tone: 'warn' };
  }
}

/**
 * Two IFUs are the same once normalised, comparing only the « 8 digits + letter » when both carry one after a
 * prefix of letters (« BF00012345B »). A digit more is another IFU (« 900012345B » is not « 00012345B »).
 */
export function sameIfu(a: string, b: string): boolean {
  const core = (v: string) => { const n = normaliseKybIfu(v) ?? ''; return /^[A-Z]*(\d{8}[A-Z])$/.exec(n)?.[1] ?? n; };
  return core(a) === core(b);
}

/**
 * An RCCM whose category and number are written apart (« …-B12-1234 », « … B1 21234 »), as its parts with the
 * number's leading zeros dropped; null when it is not a valid RCCM, or when they run together (« …B121234 »: the
 * category's digits cannot be told from the number's).
 */
function rccmParts(v: string): string | null {
  if (!isValidRccm(v) || !/[A-Z]\d{0,2}[\s./-]+\d{1,6}\s*$/.test(v.toUpperCase())) return null;
  const parts = normaliseRccm(v).split('-');
  parts[parts.length - 1] = parts[parts.length - 1]!.replace(/^0+(?=\d)/, '');
  return parts.join('-');
}

/**
 * Two RCCM numbers are the same once normalised, or written without separators, a « RC » prefix or the leading
 * zeros of the number (« BFOUA2019B1234 », « RC BF OUA 2019 B 01234 », « BF-OUA-2019-B-1234 »).
 */
export function sameRccm(a: string, b: string): boolean {
  if (normaliseRccm(a) === normaliseRccm(b)) return true;
  // Both written in parts: the parts decide (« B1-21234 » is not « B12-1234 », which run together the same)
  const pa = rccmParts(a);
  const pb = rccmParts(b);
  if (pa && pb) return pa === pb;
  const compact = (v: string) => v.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^(?:RCCM|RC|NO|N)+(?=BF)/, '')
    .replace(/([A-Z])0+(\d+)$/, '$1$2');
  return compact(a) === compact(b);
}

/** The pieces to ask for, as the « Manquante(s) » line: missing, refused or expired, then those expiring soon. */
export function kybMissingLine(items: KybItem[]): { missing: string[]; expiring: string[] } {
  const ask = documentsToRequest(items);
  const missing = ask.filter(i => i.state !== 'expiring').map(i =>
    i.state === 'rejected' ? `${i.doc.label} (à renvoyer)` : i.state === 'expired' ? `${i.doc.label} (à renouveler)` : i.doc.label);
  const expiring = ask.filter(i => i.state === 'expiring').map(i => i.doc.label);
  return { missing, expiring };
}

/**
 * A value as typed in the editor → as sent to the database (which cleans and checks it again), or undefined for an
 * account that is not exactly 4 digits or a bank name carrying any digit: an account number is never
 * sent. A capital is a whole number, as typed
 * (« 1000000 ») or grouped by thousands (« 1 000 000 », « 1.000.000 »); anything else is sent as typed and refused.
 */
export function kybDraftValue(key: KybFieldKey, draft: string): KybValue | undefined {
  const v = draft.trim();
  if (v === '') return null;
  if (key === 'account_last4') return /^\d{4}$/.test(v) ? v : undefined;
  if (key === 'bank_name') return normaliseBankName(v) ?? undefined;
  // \s also matches the narrow no-break space of the display
  if (key === 'capital' && (/^\d+$/.test(v) || /^\d{1,3}(?:[\s.]\d{3})+$/.test(v))) return Number(v.replace(/[\s.]/g, ''));
  return v;
}
