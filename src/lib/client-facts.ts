// What a client record shows, one line per fact (client record side panel): the record's own values merged with the
// values read on its KYB pieces (worker/kyb.ts), each with its proof. The record is the reference:
//   - the piece confirms it          → the record's value and « ✓ RCCM » (match)
//   - only the piece gives it        → the value read and « ✦ lu » (forme juridique, capital, a record field left empty)
//   - the record is empty            → the value read, « ✦ lu », and « Reprendre dans la fiche » (editors)
//   - the piece says something else → the record's value and the difference, with « Reprendre la pièce », « Garder la
//                                      fiche » (shared: read_fields[key].kept) and « Voir la pièce »
//   - the value read is doubtful     → a « à vérifier » chip on the line (the value read when the record is empty),
//                                      never a confident ✓ nor a difference
// A value read that cannot be compared (a regime or a tax office matching none of the record's choices) is only shown
// as information. The city is compared loosely with the head office read (✓ when it holds the city), never as a
// difference. « Division fiscale » is the group of the tax office (DGE, DME, DCI…), confirmed (« ✓ IFU ») when the
// office read is in the same group, never a difference (that one is on « Service des impôts »). Pure: src/components/contacts/ClientIdentity.tsx renders this.
//
// PRIVACY: of a RIB, only the bank's name (never a digit) and the last 4 digits of the account are ever shown.

import { clientTypeDef, type ClientType } from '@/lib/client-type';
import { fiscalDivisionGroup, fiscalDivisionLabel, matchFiscalDivision } from '@/lib/fiscal-divisions';
import { getFiscalIdLabel } from '@/lib/ohada';
import {
  KYB_DOCS, KYB_FIELD_LABEL, REGIMES, cleanReadBankName, kybItems, kybNeedsCheck, normaliseKybIfu, normaliseRccm,
  normaliseRegime,
  type ClientDocument, type KybFieldKey, type KybFieldMeta, type KybItem, type KybValue,
} from '@/lib/kyb';
import {
  kybPiece, kybPieceSays, kybReadingNote, kybShownValue, kybValidity, readDone, sameIfu, sameRccm, valueShown,
  type KybReadingLive,
} from '@/lib/kyb-panel';
import type { ClientRecord } from '@/lib/schemas';

/** The record's fields a piece can fill (« Reprendre »). */
export type ClientFactField = 'name' | 'rccm' | 'ifu' | 'taxRegime' | 'fiscalDivision';

/** A value read on a piece, as shown. */
export interface FactRead {
  doc: ClientDocument;
  key: KybFieldKey;
  value: string;
  /** « l’extrait RCCM » (after « sur »). */
  on: string;
  /** « RCCM » (on a chip). */
  short: string;
}

/** A value read with a doubt: a « à vérifier » chip on its line, until someone confirms or corrects it. */
export interface FactDoubt extends FactRead {
  /** The value's name in the editor. */
  label: string;
}

export interface FactProof { kind: 'match' | 'read'; text: string; title: string }

export interface FactTake { field: ClientFactField; value: string }

export interface FactMismatch {
  read: FactRead;
  /** « L’extrait RCCM indique » */
  says: string;
  /** The record's value, as kept by « Garder la fiche ». */
  recordValue: string;
  /** « Reprendre la pièce », when the value read fits the record. */
  take?: FactTake;
}

export interface FactRow {
  id: string;
  label: string;
  /** The value shown on the line (empty when there is only a doubt). */
  value: string;
  tone?: 'ok' | 'warn' | 'late' | 'muted';
  proof?: FactProof;
  /** The record is empty and the piece was read: « Reprendre dans la fiche ». */
  take?: FactTake & { read: FactRead };
  mismatch?: FactMismatch;
  /** The piece says something else, but someone kept the record (« Garder la fiche »). */
  kept?: { read: FactRead; byName?: string; at?: string };
  /** Read, but not comparable with the record: shown as information only. */
  info?: FactRead;
  doubts: FactDoubt[];
}

export interface PersonFacts {
  title: string;
  /** One line of its key values, shown when closed. */
  summary: string;
  rows: FactRow[];
  /** A value read with a doubt. */
  attention: boolean;
}

export interface ClientFacts {
  items: KybItem[];
  identity: FactRow[];
  fiscal: FactRow[];
  /** The record has no IFU and the client's type needs one to be invoiced. */
  ifuMissing: boolean;
  contact: FactRow[];
  /** « Gérant · Banque »: the person's piece and the bank, rarely looked at. */
  person: PersonFacts | null;
}

export type ClientFactsRecord = Pick<ClientRecord, 'name' | 'ifu' | 'rccm' | 'taxRegime' | 'fiscalDivision' | 'city' | 'country' | 'contact' | 'email' | 'phone'>;

const filled = (v?: string | null): v is string => !!v && v.trim() !== '' && v.trim() !== '—';

/** Lower case, no accents, letters and digits only. */
const fold = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Words a client's name may carry or not, whatever the register says (« KOSSI BTP SARL », « Ets KOSSI BTP »). */
const NAME_NOISE = new Set(['sarl', 'sarlu', 'sa', 'sas', 'sasu', 'snc', 'scs', 'gie', 'ei', 'scoops', 'ets', 'etablissements', 'societe', 'ste', 'the']);
const nameKey = (v: string) => fold(v).split(' ').filter(w => w && !NAME_NOISE.has(w)).join(' ');

const hasText = (v: string) => /[0-9A-Za-z]/.test(v);

/** As the database stores a kept value: blanks run together, trimmed. */
const spaced = (v: string) => v.replace(/\s+/g, ' ').trim();

interface ReadOf extends FactRead {
  raw: KybValue;
  flagged: boolean;
  meta?: KybFieldMeta;
}

/** A value as shown: a bank's name never carries a digit, an account never more than its last 4 digits. */
function shown(key: KybFieldKey, raw: KybValue | undefined): string {
  if (key === 'bank_name') return typeof raw === 'string' ? cleanReadBankName(raw) ?? '' : '';
  return kybShownValue(key, raw ?? null);
}

function readerOf(items: KybItem[], today: string) {
  const flags = new Map<string, KybFieldKey[]>();
  return (docType: string, key: KybFieldKey): ReadOf | undefined => {
    const item = items.find(i => i.doc.key === docType);
    const d = item?.stored;
    // Only finished readings count, and the values a user set
    if (!item || !d || !valueShown(d, key)) return undefined;
    const raw = d.readValues[key] ?? null;
    const value = shown(key, raw);
    if (!value) return undefined;
    if (!flags.has(docType)) flags.set(docType, readDone(d) ? kybNeedsCheck(d.docType, d.readValues, d.readFields, today) : []);
    const words = kybPiece(docType, item.doc.label);
    return {
      doc: d, key, value, on: words.the, short: words.short, raw, meta: d.readFields[key],
      flagged: flags.get(docType)!.includes(key),
    };
  };
}

const plain = (r: ReadOf): FactRead => ({ doc: r.doc, key: r.key, value: r.value, on: r.on, short: r.short });
const doubtOf = (r: ReadOf, label: string): FactDoubt => ({ ...plain(r), label });
const matchProof = (r: ReadOf, what = ''): FactProof => ({ kind: 'match', text: `✓ ${r.short}`, title: `Conforme à ${r.on}${what}` });
const readProof = (r: ReadOf): FactProof => ({ kind: 'read', text: '✦ lu', title: `Lu sur ${r.on}` });

interface Pair {
  id: string;
  label: string;
  field: ClientFactField;
  /** The record's value, as stored. */
  record: string | undefined;
  /** As shown. */
  recordShown?: (v: string) => string;
  read: ReadOf | undefined;
  /** Whether two values are the same; null when the second cannot be compared (never a match nor a difference). */
  same: (record: string, other: string) => boolean | null;
  /** The record's value for a value read, or null when it has none (no « Reprendre »). */
  toRecord: (read: string) => string | null;
  /** A value read, as shown on the line when the record is empty. */
  readShown?: (read: string) => string;
}

function pairRow(p: Pair): FactRow | null {
  const record = filled(p.record) ? p.record.trim() : '';
  const recordShown = record ? (p.recordShown ?? (v => v))(record) : '';
  const r = p.read;
  if (!r) return record ? { id: p.id, label: p.label, value: recordShown, doubts: [] } : null;
  const base = { id: p.id, label: p.label, doubts: [] as FactDoubt[] };
  // A doubtful value is never compared until someone confirms it
  if (r.flagged) return { ...base, value: recordShown, doubts: [doubtOf(r, p.label)] };
  const read = String(r.raw);
  if (!record) {
    const take = p.toRecord(read);
    return {
      ...base, value: p.readShown?.(read) ?? r.value, proof: readProof(r),
      take: take === null ? undefined : { field: p.field, value: take, read: plain(r) },
    };
  }
  const same = p.same(record, read);
  if (same === null) return { ...base, value: recordShown, info: plain(r) };
  if (same) return { ...base, value: recordShown, proof: matchProof(r) };
  // Someone kept the record against this value, and the record still holds it (as stored, whitespace aside, even a
  // value the comparison cannot map, such as a tax office of no list; or the same value written another way)
  const kept = r.meta?.kept;
  if (kept && (spaced(kept.value) === spaced(record) || p.same(record, kept.value) === true)) {
    return { ...base, value: recordShown, kept: { read: plain(r), byName: kept.by_name ?? undefined, at: kept.at ?? undefined } };
  }
  const take = p.toRecord(read);
  return {
    ...base, value: recordShown,
    mismatch: { read: plain(r), says: kybPieceSays(r.doc.docType), recordValue: record, take: take === null ? undefined : { field: p.field, value: take } },
  };
}

/** A value only the piece gives (forme juridique, capital…): « ✦ lu », or the doubt. */
function readRow(id: string, label: string, r: ReadOf | undefined): FactRow | null {
  if (!r) return null;
  if (r.flagged) return { id, label, value: '', doubts: [doubtOf(r, label)] };
  return { id, label, value: r.value, proof: readProof(r), doubts: [] };
}

const regimeOf = (v: string): string | null => {
  const r = normaliseRegime(v);
  return (REGIMES as readonly string[]).includes(r) ? r : null;
};

const sameRegime = (record: string, other: string): boolean | null => {
  const o = regimeOf(other);
  if (!o) return null;
  return (regimeOf(record) ?? record.trim().toUpperCase()) === o;
};

const sameDivision = (record: string, other: string): boolean | null => {
  const o = matchFiscalDivision(other);
  if (!o) return null;
  return (matchFiscalDivision(record) ?? record.trim()) === o;
};

/**
 * « Division fiscale »: the group of the record's tax office, « ✓ IFU » when the office read is in the same group (even
 * another office of it); the record empty, the group of the office read with « ✦ lu ». A doubtful value read proves
 * nothing, and the row never shows a difference: « Service des impôts » does.
 */
function divisionGroupRow(record: string | undefined, r: ReadOf | undefined): FactRow | null {
  const base = { id: 'division-group', label: 'Division fiscale', doubts: [] as FactDoubt[] };
  const readGroup = r && !r.flagged ? fiscalDivisionGroup(String(r.raw)) : null;
  if (filled(record)) {
    const group = fiscalDivisionGroup(record);
    if (!group) return null;
    // The office read may be another one of the group: the proof says it is only the group
    return { ...base, value: group, proof: readGroup === group ? matchProof(r!, ' (division)') : undefined };
  }
  return readGroup ? { ...base, value: readGroup, proof: readProof(r!) } : null;
}

/** A piece's validity (« Situation fiscale », « CNSS »), its doubtful dates, or « Pièce manquante » when required. */
function validityRow(
  id: string, label: string, docType: string, items: KybItem[], read: ReturnType<typeof readerOf>,
): FactRow | null {
  const item = items.find(i => i.doc.key === docType);
  if (!item) return null;
  if (!item.stored) return { id, label, value: 'Pièce manquante', tone: 'muted', doubts: [] };
  const { value, tone } = kybValidity(item);
  const short = kybPiece(docType, item.doc.label).short;
  const doubts = (['issued_on', 'valid_until'] as const)
    .map(k => read(docType, k))
    .filter((r): r is ReadOf => !!r && r.flagged)
    .map(r => doubtOf(r, `${KYB_FIELD_LABEL[r.key]} (${short})`));
  return { id, label, value, tone: tone === 'plain' ? undefined : tone, doubts };
}

function personFacts(type: ClientType, items: KybItem[], read: ReturnType<typeof readerOf>, today: string, live: KybReadingLive): PersonFacts | null {
  const keys = KYB_DOCS[type].map(d => d.key);
  const personDoc = keys.includes('cnib-gerant') ? 'cnib-gerant' : keys.includes('cnib') ? 'cnib' : null;
  const manager = personDoc === 'cnib-gerant';
  const hasRib = keys.includes('rib');
  const person = personDoc ? items.find(i => i.doc.key === personDoc) : undefined;
  const rib = hasRib ? items.find(i => i.doc.key === 'rib') : undefined;
  const name = personDoc ? read(personDoc, 'full_name') : undefined;
  // The manager named by the articles, when no identity piece names them
  const byStatuts = !name && keys.includes('statuts') ? read('statuts', 'gerant') : undefined;
  if (!person?.stored && !rib?.stored && !byStatuts) return null;

  const rows = [
    personDoc && readRow('person-name', manager ? 'Gérant' : 'Nom', name),
    readRow('person-statuts', 'Gérant (statuts)', byStatuts),
    personDoc && readRow('person-id', manager ? 'N° CNIB' : 'N° de pièce', read(personDoc, 'id_number')),
    personDoc && readRow('person-expires', 'Expire le', read(personDoc, 'expires_on')),
    readRow('bank-name', 'Banque', read('rib', 'bank_name')),
    readRow('bank-account', 'Compte', read('rib', 'account_last4')),
  ].filter((r): r is FactRow => !!r);

  const summary: string[] = [];
  const who = name ?? byStatuts;
  if (who && !who.flagged) summary.push(who.value);
  if (person?.stored) {
    const exp = read(personDoc!, 'expires_on');
    // the piece's own expiry; the one read only when the piece has none
    const until = person.validUntil ?? (exp && !exp.flagged && typeof exp.raw === 'string' ? exp.raw : undefined);
    if (until) summary.push(`${manager ? 'CNIB' : 'Pièce'} ${until < today ? 'expirée' : 'valide'}`);
  }
  const bank = [read('rib', 'bank_name'), read('rib', 'account_last4')].filter(r => r && !r.flagged).map(r => r!.value).join(' ');
  if (bank) summary.push(bank);
  if (summary.length === 0) {
    for (const i of [person, rib]) {
      const note = i ? kybReadingNote(i, live) : null;
      if (note && i) summary.push(`${kybPiece(i.doc.key, i.doc.label).name} : ${note.text}`);
    }
  }
  const title = [personDoc ? (manager || byStatuts ? 'Gérant' : 'Pièce d’identité') : 'Gérant', hasRib ? 'Banque' : null]
    .filter(Boolean).join(' · ');
  return { title, summary: summary.join(' · ') || 'Rien de lu pour l’instant', rows, attention: rows.some(r => r.doubts.length > 0) };
}

/** The facts of a client record, its KYB pieces read (only those its type asks for) merged in. */
export function clientFacts(
  client: ClientFactsRecord, type: ClientType, docs: ClientDocument[], today: string,
  live: KybReadingLive = () => false,
): ClientFacts {
  const items = kybItems(type, docs, today);
  const read = readerOf(items, today);

  const siege = read('rccm', 'siege');
  const city = filled(client.city) ? client.city : '';
  const siegeRow: FactRow | null = !siege ? null
    : siege.flagged ? readRow('siege', 'Siège', siege)
      // Loosely: the head office holds the city of the record; never a difference for an address
      : city && ` ${fold(siege.value)} `.includes(` ${fold(city)} `)
        ? { id: 'siege', label: 'Siège', value: siege.value, proof: matchProof(siege, ' (ville)'), doubts: [] }
        : readRow('siege', 'Siège', siege);

  const denomination = read('rccm', 'denomination');
  const identity = [
    // The name is the header's: the line only shows when a piece speaks of it
    denomination ? pairRow({
      id: 'name', label: 'Dénomination', field: 'name', record: client.name, read: denomination,
      same: (a, b) => nameKey(a) === nameKey(b), toRecord: v => v.trim() || null,
    }) : null,
    readRow('forme', 'Forme juridique', read('rccm', 'forme_juridique')),
    pairRow({
      id: 'rccm', label: 'RCCM', field: 'rccm', record: client.rccm, read: read('rccm', 'rccm_number'),
      same: (a, b) => (hasText(a) && hasText(b) ? sameRccm(a, b) : null), toRecord: v => normaliseRccm(v) || null,
    }),
    readRow('registered', 'Immatriculée le', read('rccm', 'registered_on')),
    siegeRow,
    readRow('capital', 'Capital', read('statuts', 'capital')),
  ].filter((r): r is FactRow => !!r);

  const fiscal = [
    pairRow({
      id: 'ifu', label: getFiscalIdLabel(client.country), field: 'ifu', record: client.ifu, read: read('ifu', 'ifu_number'),
      same: (a, b) => (hasText(a) && hasText(b) ? sameIfu(a, b) : null), toRecord: v => normaliseKybIfu(v),
    }),
    pairRow({
      id: 'regime', label: 'Régime', field: 'taxRegime', record: client.taxRegime, read: read('ifu', 'regime'),
      same: sameRegime, toRecord: regimeOf,
    }),
    divisionGroupRow(client.fiscalDivision, read('ifu', 'division_fiscale')),
    pairRow({
      id: 'division', label: 'Service des impôts', field: 'fiscalDivision', record: client.fiscalDivision,
      recordShown: fiscalDivisionLabel, read: read('ifu', 'division_fiscale'), same: sameDivision, toRecord: matchFiscalDivision,
      readShown: v => { const code = matchFiscalDivision(v); return code ? fiscalDivisionLabel(code) : v; },
    }),
    validityRow('asf', 'Situation fiscale', 'asf', items, read),
    validityRow('cnss', 'CNSS', 'cnss', items, read),
  ].filter((r): r is FactRow => !!r);

  const line = (id: string, label: string, value?: string): FactRow | null =>
    filled(value) ? { id, label, value: value.trim(), doubts: [] } : null;
  const contact = [
    line('contact', 'Contact principal', client.contact),
    line('email', 'E-mail', client.email),
    line('phone', 'Téléphone', client.phone),
    // The head office read says more than the city when it holds it (or the record has none); a city the head
    // office does not hold stays, so the record's value is never hidden by another one read
    siegeRow?.value && (siegeRow.proof?.kind === 'match' || !city)
      // the country stays: the head office read rarely names it
      ? line('country', 'Pays', client.country)
      : line('city', 'Ville', [client.city, client.country].filter(filled).join(', ')),
  ].filter((r): r is FactRow => !!r);

  return {
    items, identity, fiscal, contact,
    ifuMissing: clientTypeDef(type).ifuRequired && !filled(client.ifu),
    person: personFacts(type, items, read, today, live),
  };
}

/** The patch of the client record for « Reprendre »: only that one field. */
/**
 * The ids of the stored KYB files « Pièces KYB » lists (those the client's type asks for), which « Documents » does
 * not repeat. Undefined while the KYB list is loading: « Documents » then hides every KYB file rather than flash them.
 */
export function kybListedIds(facts: Pick<ClientFacts, 'items'>, loading: boolean): ReadonlySet<string> | undefined {
  if (loading) return undefined;
  return new Set(facts.items.flatMap(i => (i.stored ? [i.stored.id] : [])));
}

export function takePatch(take: FactTake): Partial<ClientRecord> {
  return { [take.field]: take.value };
}
