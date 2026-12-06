// The « Dossier KYB » of a client record, as information rather than files: the values read on the client's KYB
// pieces (worker/kyb.ts), grouped by theme (company, tax and social, manager, bank), with the state of the pieces
// they come from, the values to check, and what differs from the client's record. Pure: the component
// (src/components/contacts/KybSection.tsx) only renders this.

import type { ClientType } from '@/lib/client-type';
import {
  KYB_DOCS, KYB_FIELD_LABEL, documentsToRequest, kybItems, kybNeedsCheck, kybValueLabel, normaliseBankName,
  normaliseKybIfu, normaliseRccm,
  type ClientDocument, type KybFieldKey, type KybItem, type KybValue,
} from '@/lib/kyb';

export type KybGroupKey = 'entreprise' | 'fiscal' | 'gerant' | 'banque' | 'ecart';
export const KYB_GROUP_KEYS: readonly KybGroupKey[] = ['entreprise', 'fiscal', 'gerant', 'banque', 'ecart'];

/** How a value is shown: as read, to check (amber), fine (green), a warning (amber) or bad (red). */
export type KybRowTone = 'plain' | 'check' | 'ok' | 'warn' | 'late';

export interface KybPanelRow {
  id: string;
  label: string;
  value: string;
  tone: KybRowTone;
  /** The value read that needs checking (tone « check »): it can be confirmed or corrected. */
  field?: { doc: ClientDocument; key: KybFieldKey; label: string };
}

/** Part of a group's source line: some pieces and their common state (« Extrait RCCM, Statuts · vérifiés »). */
export interface KybSourcePart {
  items: KybItem[];
  text: string;
  /** The reading of these pieces failed, stopped or never started: writers can start it again. */
  rereadable: boolean;
}

export interface KybPanelGroup {
  key: KybGroupKey;
  title: string;
  rows: KybPanelRow[];
  /** One line of its key values, shown when the group is closed. */
  summary: string;
  source: KybSourcePart[];
  /** The source line as text (for the Écart group: the explanation). */
  sourceText: string;
  /** The pieces of the group the client has (for « Vérifier » and « Voir la pièce »). */
  pieces: KybItem[];
  /** Something to check: a value flagged, or a piece to check, expired or refused. */
  attention: boolean;
}

interface FieldDef {
  doc: string;
  key: KybFieldKey;
  label?: string;
  /** Its form in the closed group's summary; left out of the summary when absent. */
  summary?: (v: string) => string;
}

interface StatusDef { doc: string; label: string; short: string }

interface GroupDef {
  key: Exclude<KybGroupKey, 'ecart'>;
  title: string;
  docs: string[];
  fields: FieldDef[];
  /** Rows from a piece's validity rather than a value read (« Situation fiscale : À jour »). */
  statuses?: StatusDef[];
}

const same = (v: string) => v;

const GROUPS: GroupDef[] = [
  {
    key: 'entreprise', title: 'Entreprise', docs: ['rccm', 'statuts'],
    fields: [
      { doc: 'rccm', key: 'denomination', summary: same },
      { doc: 'rccm', key: 'forme_juridique', summary: same },
      { doc: 'rccm', key: 'rccm_number', summary: v => `RCCM ${v}` },
      { doc: 'rccm', key: 'registered_on' },
      { doc: 'rccm', key: 'siege' },
      { doc: 'statuts', key: 'capital' },
      { doc: 'statuts', key: 'gerant' },
    ],
  },
  {
    key: 'fiscal', title: 'Fiscal et social', docs: ['ifu', 'asf', 'cnss'],
    fields: [
      { doc: 'ifu', key: 'ifu_number', summary: v => `IFU ${v}` },
      { doc: 'ifu', key: 'regime', summary: same },
      { doc: 'ifu', key: 'division_fiscale' },
    ],
    statuses: [{ doc: 'asf', label: 'Situation fiscale', short: 'ASF' }, { doc: 'cnss', label: 'CNSS', short: 'CNSS' }],
  },
  {
    key: 'gerant', title: 'Gérant', docs: ['cnib-gerant', 'cnib'],
    fields: [
      { doc: 'cnib-gerant', key: 'full_name', summary: same },
      { doc: 'cnib-gerant', key: 'id_number', label: 'N° CNIB' },
      { doc: 'cnib-gerant', key: 'expires_on' },
      { doc: 'cnib', key: 'full_name', summary: same },
      { doc: 'cnib', key: 'id_number', label: 'N° de pièce' },
      { doc: 'cnib', key: 'expires_on' },
    ],
  },
  {
    key: 'banque', title: 'Banque', docs: ['rib'],
    fields: [
      { doc: 'rib', key: 'bank_name', summary: same },
      { doc: 'rib', key: 'account_last4', summary: same },
    ],
  },
];

/** The short name of each piece in a source line, and how its participles agree (« vérifiée », « vérifiés »). */
const PIECE: Record<string, { name: string; fem: boolean; plural: boolean }> = {
  rccm: { name: 'Extrait RCCM', fem: false, plural: false },
  statuts: { name: 'Statuts', fem: false, plural: true },
  ifu: { name: 'Attestation IFU', fem: true, plural: false },
  asf: { name: 'ASF', fem: true, plural: false },
  cnss: { name: 'Attestation CNSS', fem: true, plural: false },
  'cnib-gerant': { name: 'CNIB du gérant', fem: true, plural: false },
  cnib: { name: 'CNIB ou passeport', fem: true, plural: false },
  rib: { name: 'RIB', fem: false, plural: false },
};

const pieceOf = (key: string, label: string) => PIECE[key] ?? { name: label, fem: false, plural: false };

/** « vérifié » agreeing with the pieces it describes. */
function agree(base: string, items: KybItem[]): string {
  const ps = items.map(i => pieceOf(i.doc.key, i.doc.label));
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

/** A piece's state for the source line: its reading while it is not done, else whether it is checked. */
function pieceStateKey(item: KybItem, live: KybReadingLive): string {
  const s = item.stored!;
  if (s.readStatus === 'pending' || s.readStatus === 'reading') {
    if (live(s)) return 'reading';
    return s.readStatus === 'pending' ? 'notread' : 'stopped';
  }
  // A file over the reading's size limit: reading it again would fail again
  if (s.readStatus === 'failed') return s.readError === KYB_TOO_LARGE_TO_READ ? 'toolarge' : 'failed';
  if (s.readStatus === 'unreadable') return 'unreadable';
  if (item.state === 'expiring' && item.validUntil) return `expiring:${item.validUntil}`;
  if (item.state === 'verified' && item.validUntil) return `verified:${item.validUntil}`;
  return item.state;
}

function stateText(key: string, items: KybItem[]): string {
  const [kind, date] = key.split(':');
  switch (kind) {
    case 'reading': return 'lecture en cours…';
    case 'notread': return `pas encore ${agree('lu', items)}`;
    case 'stopped': return 'lecture interrompue';
    case 'failed': return 'lecture échouée';
    case 'toolarge': return 'trop lourd pour la lecture automatique (4 Mo max)';
    case 'unreadable': return 'lecture impossible';
    case 'expiring': return `valable jusqu’au ${dateLabel(date!)}`;
    case 'verified': return date ? `${agree('vérifié', items)}, valable jusqu’au ${dateLabel(date)}` : agree('vérifié', items);
    case 'to-check': return 'à vérifier';
    case 'expired': return agree('expiré', items);
    case 'rejected': return agree('refusé', items);
    default: return '';
  }
}

/** The source line of a group: its pieces, grouped by common state, in the order of the group. */
const REREADABLE = ['failed', 'notread', 'stopped', 'unreadable'];

export function kybSourceParts(pieces: KybItem[], live: KybReadingLive = d => readingUnderWay(d)): KybSourcePart[] {
  const parts: { key: string; items: KybItem[] }[] = [];
  for (const item of pieces) {
    if (!item.stored) continue;
    const key = pieceStateKey(item, live);
    const part = parts.find(p => p.key === key);
    if (part) part.items.push(item); else parts.push({ key, items: [item] });
  }
  return parts.map(p => ({ items: p.items, text: stateText(p.key, p.items), rereadable: REREADABLE.includes(p.key) }));
}

/** « Extrait RCCM, Statuts · vérifiés »; with several states, « Attestation IFU à vérifier · ASF vérifiée, … ». */
export function kybSourceText(parts: KybSourcePart[]): string {
  const names = (p: KybSourcePart) => p.items.map(i => pieceOf(i.doc.key, i.doc.label).name).join(', ');
  if (parts.length === 1) return `${names(parts[0]!)} · ${parts[0]!.text}`;
  return parts.map(p => `${names(p)} ${p.text}`).join(' · ');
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
const readDone = (d: ClientDocument) => d.readStatus === 'read' || d.readStatus === 'to_check';

/**
 * Whether a value of a stored piece is shown: once its reading is done, or whatever the reading's state when a user
 * set it (a value typed on an « unreadable » piece, or kept while the piece is read again).
 */
const valueShown = (d: ClientDocument, key: KybFieldKey) => readDone(d) || d.readFields[key]?.source === 'user';

/** A row of a piece's validity (« Situation fiscale », « CNSS »), from the piece's own dates. */
function statusRow(def: StatusDef, item: KybItem): { row: KybPanelRow; short: string } {
  const until = item.validUntil ? dateLabel(item.validUntil) : '';
  let value: string; let tone: KybRowTone; let short: string;
  switch (item.state) {
    case 'expired': value = until ? `Expirée le ${until}` : 'Expirée'; tone = 'late'; short = `${def.short} expirée`; break;
    case 'rejected': value = 'Pièce refusée'; tone = 'late'; short = `${def.short} refusée`; break;
    case 'expiring': value = `Expire le ${until}`; tone = 'warn'; short = `${def.short} expire le ${until}`; break;
    case 'verified': value = until ? `À jour · jusqu’au ${until}` : 'À jour'; tone = 'ok'; short = `${def.short} à jour`; break;
    // Not checked yet: say nothing of the situation, only the date read if any
    default: value = until ? `Jusqu’au ${until}` : 'Date inconnue'; tone = until ? 'plain' : 'warn'; short = `${def.short} à vérifier`;
  }
  return { row: { id: `${def.doc}-status`, label: def.label, value, tone }, short };
}

function buildGroup(def: GroupDef, items: KybItem[], today: string, live: KybReadingLive): KybPanelGroup | null {
  const pieces = def.docs.map(k => items.find(i => i.doc.key === k)).filter((i): i is KybItem => !!i);
  if (!pieces.some(i => i.stored)) return null;
  const flaggedOf = new Map<string, KybFieldKey[]>();
  for (const i of pieces) {
    const s = i.stored;
    if (s && readDone(s)) flaggedOf.set(i.doc.key, kybNeedsCheck(s.docType, s.readValues, s.readFields, today));
  }
  const rows: KybPanelRow[] = [];
  const summary: string[] = [];
  for (const f of def.fields) {
    const item = pieces.find(i => i.doc.key === f.doc);
    const s = item?.stored;
    if (!s || !valueShown(s, f.key)) continue;
    const value = kybShownValue(f.key, s.readValues[f.key]);
    if (!value) continue;
    const label = f.label ?? KYB_FIELD_LABEL[f.key];
    const check = (flaggedOf.get(f.doc) ?? []).includes(f.key);
    rows.push({ id: `${f.doc}-${f.key}`, label, value, tone: check ? 'check' : 'plain', field: check ? { doc: s, key: f.key, label } : undefined });
    if (f.summary) summary.push(f.summary(value));
  }
  for (const st of def.statuses ?? []) {
    const item = pieces.find(i => i.doc.key === st.doc);
    if (!item?.stored) continue;
    const { row, short } = statusRow(st, item);
    rows.push(row);
    summary.push(short);
    // Each date read with a doubt, as read: the value « Confirmer » keeps is the one shown
    for (const key of ['issued_on', 'valid_until'] as const) {
      if (!(flaggedOf.get(st.doc) ?? []).includes(key)) continue;
      const value = kybShownValue(key, item.stored.readValues[key]);
      if (!value) continue;
      const label = `${KYB_FIELD_LABEL[key]} (${st.short})`;
      rows.push({ id: `${st.doc}-${key}`, label, value, tone: 'check', field: { doc: item.stored, key, label } });
    }
  }
  // The person's piece: say whether it is still valid
  if (def.key === 'gerant') {
    const item = pieces.find(i => i.stored);
    const exp = item?.stored?.readValues.expires_on;
    // the piece's own expiry, as the source line; the one read only when the piece has none
    const until = item?.validUntil ?? (typeof exp === 'string' ? exp : undefined);
    if (item && until) summary.push(`${item.doc.key === 'cnib-gerant' ? 'CNIB' : 'Pièce'} ${until < today ? 'expirée' : 'valide'}`);
  }
  const source = kybSourceParts(pieces, live);
  const attention = rows.some(r => r.tone === 'check')
    || pieces.some(i => i.state === 'to-check' || i.state === 'expired' || i.state === 'rejected');
  const sourceText = kybSourceText(source);
  return {
    key: def.key,
    title: def.key === 'gerant' && !pieces.some(i => i.doc.key === 'cnib-gerant') ? 'Identité' : def.title,
    rows, summary: summary.join(' · ') || sourceText, source, sourceText, pieces: pieces.filter(i => i.stored), attention,
  };
}

/** What a client record says, to compare with what was read. */
export interface KybRecordIds { ifu?: string; rccm?: string }

export interface KybMismatch { key: 'ifu' | 'rccm'; label: string; record: string; read: string }

const hasText = (v?: string) => !!v && /[0-9A-Za-z]/.test(v);

/** Two IFUs are the same once normalised, comparing only the « 8 digits + letter » when both carry one. */
function sameIfu(a: string, b: string): boolean {
  const core = (v: string) => { const n = normaliseKybIfu(v) ?? ''; return /(\d{8}[A-Z])$/.exec(n)?.[1] ?? n; };
  return core(a) === core(b);
}

/**
 * Two RCCM numbers are the same once normalised, or written without separators, a « RC » prefix or the leading
 * zeros of the number (« BFOUA2019B1234 », « RC BF OUA 2019 B 01234 », « BF-OUA-2019-B-1234 »).
 */
function sameRccm(a: string, b: string): boolean {
  if (normaliseRccm(a) === normaliseRccm(b)) return true;
  const compact = (v: string) => v.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^(?:RCCM|RC|NO|N)+(?=BF)/, '')
    .replace(/([A-Z])0+(\d+)$/, '$1$2');
  return compact(a) === compact(b);
}

/** The values read that differ from the client's record (IFU, RCCM), once both are normalised. */
export function kybMismatches(record: KybRecordIds, docs: ClientDocument[]): KybMismatch[] {
  const value = (docType: string, key: KybFieldKey) => {
    const d = docs.find(x => x.docType === docType && valueShown(x, key));
    const v = d?.readValues[key];
    return typeof v === 'string' && hasText(v) ? v : undefined;
  };
  const out: KybMismatch[] = [];
  const ifu = value('ifu', 'ifu_number');
  if (ifu && hasText(record.ifu) && !sameIfu(ifu, record.ifu!)) {
    out.push({ key: 'ifu', label: 'IFU sur la fiche', record: record.ifu!.trim(), read: ifu });
  }
  const rccm = value('rccm', 'rccm_number');
  if (rccm && hasText(record.rccm) && !sameRccm(rccm, record.rccm!)) {
    out.push({ key: 'rccm', label: 'RCCM sur la fiche', record: record.rccm!.trim(), read: rccm });
  }
  return out;
}

function ecartGroup(mismatches: KybMismatch[]): KybPanelGroup | null {
  if (mismatches.length === 0) return null;
  const what = mismatches.map(m => (m.key === 'ifu' ? 'un autre IFU' : 'un autre RCCM')).join(' et ');
  const text = `La fiche client indique ${what}.`;
  return {
    key: 'ecart', title: 'Écart avec la fiche',
    rows: mismatches.map(m => ({ id: `ecart-${m.key}`, label: m.label, value: m.record, tone: 'warn' as const })),
    summary: text, source: [], sourceText: text, pieces: [], attention: true,
  };
}

export interface KybPanel {
  items: KybItem[];
  groups: KybPanelGroup[];
}

/** The groups of a client's KYB panel: only those of its type with a piece, then the differences with its record. */
export function kybPanel(
  type: ClientType, docs: ClientDocument[], record: KybRecordIds, today: string, live: KybReadingLive = d => readingUnderWay(d),
): KybPanel {
  const items = kybItems(type, docs, today);
  const groups = GROUPS.map(g => buildGroup(g, items, today, live)).filter((g): g is KybPanelGroup => !!g);
  const ecart = ecartGroup(kybMismatches(record, docs.filter(d => KYB_DOCS[type].some(k => k.key === d.docType))));
  if (ecart) groups.push(ecart);
  return { items, groups };
}

/** Open by default: the groups with something to check, and the differences with the record. */
export function kybGroupDefaultOpen(group: Pick<KybPanelGroup, 'key' | 'attention'>): boolean {
  return group.key === 'ecart' || group.attention;
}

/** Whether a group shows open: the user's last choice for it wins over the default. */
export function kybGroupOpen(group: Pick<KybPanelGroup, 'key' | 'attention'>, choices: Partial<Record<KybGroupKey, boolean>>): boolean {
  return choices[group.key] ?? kybGroupDefaultOpen(group);
}

/** The user's open / closed choice per group, remembered in the browser (not per client). */
export const KYB_GROUPS_STORAGE_KEY = 'billio.kyb.groups';

export function loadKybGroupChoices(storage: Pick<Storage, 'getItem'> | undefined): Partial<Record<KybGroupKey, boolean>> {
  try {
    const raw = storage?.getItem(KYB_GROUPS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Partial<Record<KybGroupKey, boolean>> = {};
    for (const k of KYB_GROUP_KEYS) {
      const v = (parsed as Record<string, unknown>)[k];
      if (typeof v === 'boolean') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveKybGroupChoices(storage: Pick<Storage, 'setItem'> | undefined, choices: Partial<Record<KybGroupKey, boolean>>): void {
  try {
    storage?.setItem(KYB_GROUPS_STORAGE_KEY, JSON.stringify(choices));
  } catch {
    // private window or storage blocked: the choice lasts for the page only
  }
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
 * account that is not exactly 4 digits or a bank name carrying a run of 3 digits or more: an account number is never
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
