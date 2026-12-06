// The automatic reading of a client's KYB documents (RCCM, statuts, IFU, attestations, CNIB, RIB).
//
//   POST /api/kyb/:id/read  reads the file of a row of public.client_documents with Workers AI
//                           (@cf/cloudflare/clairic) and stores what was read, with a confidence per value, in
//                           client_documents.read_values / read_fields
//
// The same design as the Coffre's reading (worker/documents.ts): the row and the file are fetched WITH THE USER'S
// TOKEN, so RLS and the storage policies of the « kyb » bucket decide who may have a document read, and
// can_request_kyb_reading (asked with that token) refuses a user who could not change the row (observers). A
// reading starts only on a document not read yet, or whose reading is stuck (apply_kyb_reading enforces the same
// rule under a row lock). The result is written by apply_kyb_reading, granted to service_role only: a browser can
// never forge a confidence, and the function never overwrites a value the user corrected. It also refuses a result
// for a file that was replaced while it was being read.
//
// PRIVACY: for a RIB the model is asked for the account number, which is cut to its LAST 4 DIGITS here, in
// parseKybReading, before anything is written, logged or answered. Logs only carry ids and error messages, never
// a value read.
//
// No Cloudflare global types here: src/lib/tests/kyb-worker.test.ts imports this file and is type-checked by
// tsconfig.app.json.

import { serviceRpc, userHeaders } from './supabase';
import {
  CLAIRIC_FIELDS, CLAIRIC_MAX_BYTES, CLAIRIC_MODEL, clairicAnswers, dataUrl, toAmount, toDate, toText,
  type DocumentsEnv,
} from './documents';
import {
  KYB_CAPITAL_MAX,
  KYB_FIELDS, cleanReadBankName, isKybReadDocType, kybReadingStatus, mayStartReading, normaliseFormeJuridique,
  normaliseKybIfu, normaliseLast4, normaliseRccm, normaliseRegime,
  type KybFieldKey, type KybFieldMeta, type KybFieldMetas, type KybReadDocType, type KybValue, type KybValues,
} from './kyb-rules';

export type KybEnv = DocumentsEnv;

/** The app's own limit for KYB files (src/lib/api/client-documents.ts, KYB_MAX_BYTES). */
export const KYB_MAX_BYTES = 10 * 1024 * 1024;
export const KYB_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
type KybMime = (typeof KYB_MIME_TYPES)[number];
const MIME_BY_EXT: Record<string, KybMime> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

const ROUTE = /^\/api\/kyb\/([0-9a-f-]{36})\/read$/;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// ---- the model's request -----------------------------------------------------------------------------------------

/** The key asked of the model for a stored value: the RIB's account number is asked whole, then cut to 4 digits. */
const MODEL_KEY: Partial<Record<KybFieldKey, string>> = { account_last4: 'account_number' };
const modelKey = (k: KybFieldKey) => MODEL_KEY[k] ?? k;

// Field specs follow Clairic's input schema (a key the field's type does not take is rejected), as CLAIRIC_FIELDS.
// Dates and the capital must be printed on the document (source_only): the model never computes or guesses them.
const TEXT = (instructions: string, maxLength = 200) => ({ type: 'text', maxLength, instructions });
const DATE = (instructions: string) => ({ type: 'date', source_only: true, instructions });

const SPECS: Record<string, Record<string, unknown>> = {
  denomination: TEXT('Dénomination sociale (raison sociale) de l’entreprise immatriculée'),
  forme_juridique: TEXT('Forme juridique de l’entreprise (SARL, SARLU, SA, SAS, EI, SNC, GIE…)', 80),
  rccm_number: TEXT('Numéro d’immatriculation au RCCM, par exemple BF-OUA-2019-B-1234', 40),
  registered_on: DATE('Date d’immatriculation au RCCM'),
  siege: TEXT('Adresse du siège social'),
  capital: {
    type: 'number', integer: true, minimum: 0, unit: 'XOF', source_only: true,
    instructions: 'Capital social, en F CFA, tel qu’imprimé sur les statuts',
  },
  gerant: TEXT('Nom et prénoms du gérant (ou du dirigeant) désigné dans les statuts'),
  // lenient on purpose: « IFU : 0012 3456 X » is accepted, normaliseIfu() cleans it
  ifu_number: { type: 'text', pattern: CLAIRIC_FIELDS.supplier_ifu.pattern, maxLength: 30, instructions: 'Numéro IFU de l’entreprise (8 chiffres et une lettre)' },
  regime: TEXT('Régime d’imposition (RNI : réel normal, RSI : réel simplifié, CME : contribution des micro-entreprises…)', 80),
  division_fiscale: TEXT('Service des impôts de rattachement (division fiscale), par exemple DGE, DME Ouaga I, DCI Ouaga II', 100),
  issued_on: DATE('Date de délivrance de l’attestation'),
  valid_until: DATE('Date de fin de validité de l’attestation, seulement si elle est imprimée'),
  full_name: TEXT('Nom et prénoms du titulaire de la pièce d’identité'),
  id_number: TEXT('Numéro de la carte d’identité (CNIB) ou du passeport', 40),
  expires_on: DATE('Date d’expiration de la pièce d’identité'),
  bank_name: TEXT('Nom de la banque qui tient le compte', 120),
  account_number: TEXT('Numéro du compte bancaire (les chiffres du compte, sans le code banque, le code guichet ni la clé RIB)', 60),
};

/** The Clairic field specs for one kind of document, by the key asked of the model. */
export function kybClairicFields(docType: KybReadDocType): Record<string, Record<string, unknown>> {
  return Object.fromEntries(KYB_FIELDS[docType].map((k) => [modelKey(k), SPECS[modelKey(k)]!]));
}

/** The input of env.AI.run('@cf/cloudflare/clairic', …) for one KYB file. `todayIso` is YYYY-MM-DD. */
export function kybClairicRequest(docType: KybReadDocType, bytes: Uint8Array, mime: string, todayIso: string): Record<string, unknown> {
  const file = dataUrl(bytes, mime);
  return {
    model: 'clairic',
    // Empty, as for the Coffre: text answers are spans of the state, the context lives in the field instructions
    state: '',
    reference_date: todayIso,
    fields: kybClairicFields(docType),
    ...(mime === 'application/pdf' ? { documents: [file] } : { images: [file] }),
  };
}

// ---- the model's answer ------------------------------------------------------------------------------------------

export interface ParsedKybReading {
  values: KybValues;
  fields: Partial<Record<KybFieldKey, Pick<KybFieldMeta, 'source' | 'confidence' | 'p_null'>>>;
}

/**
 * The capital as printed → whole F CFA: as toAmount, also with cents (« 1.000.000,00 F ») or the currency in words
 * (« 1 000 000 francs CFA »).
 */
export function toCapital(raw: unknown): number | null {
  const n = typeof raw === 'string'
    ? toAmount(raw.trim().replace(/\s*(francs?\s*(CFA)?|F\s*CFA|FCFA|XOF|F)\.?$/i, '').replace(/[.,]00$/, ''))
    : toAmount(raw);
  // as the database (kyb_clean_value): the status is computed on the values that will be stored
  return n !== null && n <= KYB_CAPITAL_MAX ? n : null;
}

function kybValueOf(key: KybFieldKey, raw: unknown): KybValue {
  if (raw === null || raw === undefined) return null;
  switch (key) {
    case 'registered_on': case 'issued_on': case 'valid_until': case 'expires_on': return toDate(raw);
    case 'capital': return toCapital(raw);
    // the whole number never leaves this line: only its last 4 digits do
    case 'account_last4': return typeof raw === 'string' || typeof raw === 'number' ? normaliseLast4(String(raw)) : null;
    case 'ifu_number': { const t = toText(raw); return t ? normaliseKybIfu(t) : null; }
    case 'rccm_number': { const t = toText(raw); return t ? normaliseRccm(t) : null; }
    case 'forme_juridique': { const t = toText(raw); return t ? normaliseFormeJuridique(t) : null; }
    case 'regime': { const t = toText(raw); return t ? normaliseRegime(t) : null; }
    // never a name carrying the account number
    case 'bank_name': { const t = toText(raw); return t ? cleanReadBankName(t) : null; }
    default: return toText(raw);
  }
}

/**
 * The model's output → the values to store for this kind of document, and their confidence. A value is null when it
 * was not read, or when the model thinks it is probably not on the document (p_null > 0.5). Null when the output is
 * not an answer at all.
 */
export function parseKybReading(docType: KybReadDocType, output: unknown): ParsedKybReading | null {
  const answers = clairicAnswers(output);
  if (!answers) return null;
  const values: KybValues = {};
  const fields: ParsedKybReading['fields'] = {};
  for (const key of KYB_FIELDS[docType]) {
    values[key] = null;
    const a = answers[modelKey(key)];
    if (!a) continue;
    const confidence = a.confidence ?? null;
    const pNull = a.p_null ?? null;
    const absent = pNull !== null && pNull > 0.5;
    values[key] = absent ? null : kybValueOf(key, a.value);
    fields[key] = { source: 'ocr', confidence, p_null: pNull };
  }
  return { values, fields };
}

// ---- the route ---------------------------------------------------------------------------------------------------

interface KybRow {
  id: string; org_id: string; doc_type: string; file_path: string;
  read_status: string; read_at: string | null; read_values: unknown; read_fields: unknown;
  /** The read_at this request's claim set: its results are written only while the row is still in that reading. */
  reading_at?: string;
}

const ROW_COLUMNS = 'id,org_id,doc_type,file_path,read_status,read_at,read_values,read_fields';

/** The row's values as apply_kyb_reading leaves them, read under its row lock. */
interface StoredReading { values: unknown; fields: unknown; readAt?: string }

const apply = (env: KybEnv, row: KybRow, values: KybValues, fields: Record<string, unknown>, status: string, error: string | null) =>
  serviceRpc<unknown>(env, 'apply_kyb_reading', {
    p_id: row.id, p_values: values, p_fields: fields, p_status: status, p_error: error, p_file_path: row.file_path,
    // a result of this reading only (not of a newer one, started after a user's correction ended this one)
    ...(status !== 'reading' && row.reading_at ? { p_reading_at: row.reading_at } : {}),
  });

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** apply_kyb_reading's answer, or null when it is not {values, fields, read_at?}. */
const storedOf = (out: unknown): StoredReading | null =>
  isObject(out) && isObject(out.values) && isObject(out.fields)
    ? { values: out.values, fields: out.fields, ...(typeof out.read_at === 'string' ? { readAt: out.read_at } : {}) }
    : null;

/** Marks the reading failed; never throws (the file may have been replaced meanwhile: then nothing is changed). */
const fail = (env: KybEnv, row: KybRow, error: string) =>
  apply(env, row, {}, {}, 'failed', error).catch((err) => console.error('[kyb] status not saved', row.id, errorText(err)));

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

const SUPERSEDED = { error: 'superseded', message: 'La lecture de ce document a été reprise ou terminée entre-temps.' };
const NOT_REREADABLE = { error: 'already_read', message: 'Ce document est déjà lu, ou sa lecture est en cours.' };
const FILE_CHANGED = { error: 'file_changed', message: 'Le fichier a été remplacé pendant la lecture.' };
const UNAVAILABLE = { error: 'unavailable', message: 'Lecture automatique indisponible. Réessayez dans quelques minutes.' };
const TOO_LARGE_TO_READ = { error: 'too_large_to_read', message: 'Fichier trop lourd pour la lecture automatique (4 Mo max).' };

async function readKyb(request: Request, env: KybEnv, id: string): Promise<Response> {
  const user = userHeaders(request);
  if (!user) return json(401, { error: 'not_signed_in', message: 'Reconnectez-vous pour lancer la lecture.' });

  // the row, as the user sees it: RLS decides
  const rowRes = await fetch(
    `${env.SUPABASE_URL}/rest/v1/client_documents?id=eq.${id}&select=${ROW_COLUMNS}`,
    { headers: { ...user, Accept: 'application/vnd.pgrst.object+json' } },
  );
  if (rowRes.status !== 200) return json(404, { error: 'not_found', message: 'Document introuvable.' });
  const row = { ...((await rowRes.json()) as KybRow), id };

  // seeing the row is not enough: the reading rewrites it with the service role, so the user must be able to change it
  const canRes = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/can_request_kyb_reading`, {
    method: 'POST',
    headers: { ...user, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_id: id }),
  });
  if (!canRes.ok || (await canRes.json().catch(() => false)) !== true) {
    return json(403, { error: 'forbidden', message: 'Vous ne pouvez pas lancer la lecture de ce document.' });
  }
  if (!isKybReadDocType(row.doc_type)) {
    return json(422, { error: 'unsupported_doc_type', message: 'Ce type de document n’est pas lu automatiquement.' });
  }
  if (!mayStartReading(row.read_status, row.read_at)) return json(409, NOT_REREADABLE);

  // the claim answers the row's values as committed under its lock: every correction made before it (none can be
  // made during the reading, and one made once it is stuck ends it), unlike the row read above
  let claimed: StoredReading;
  try {
    claimed = storedOf(await apply(env, row, {}, {}, 'reading', null)) ?? { values: row.read_values, fields: row.read_fields };
  } catch (err) {
    const message = errorText(err);
    // another request started it first (the database checks the state under a row lock), or the file just changed
    if (message.includes('kyb_not_rereadable')) return json(409, NOT_REREADABLE);
    if (message.includes('kyb_file_changed')) return json(409, FILE_CHANGED);
    console.error('[kyb] reading not started', id, message);
    return json(502, UNAVAILABLE);
  }

  // from now on, every write is a result of this claim's reading
  const reading: KybRow = { ...row, ...(claimed.readAt ? { reading_at: claimed.readAt } : {}) };
  try {
    return await readFile(env, user, reading, row.doc_type, claimed);
  } catch (err) {
    const message = errorText(err);
    // the file was replaced while it was being read: the new file's reading owns the row now
    if (message.includes('kyb_file_changed')) return json(409, FILE_CHANGED);
    // the row is no longer being read by this request (another reading took over, or this result was already
    // written and only its answer was lost): leave the row as it is, never mark it 'failed'
    if (message.includes('kyb_not_reading')) return json(409, SUPERSEDED);
    // whatever broke after the row was marked 'reading', it must not stay 'reading'
    console.error('[kyb] reading failed', id, message);
    await fail(env, reading, 'unexpected error');
    return json(502, UNAVAILABLE);
  }
}

/** The file's type: as stored, else from its extension; null when it is not one the reading takes. */
function mimeOf(contentType: string | null, path: string): KybMime | null {
  const stored = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  if ((KYB_MIME_TYPES as readonly string[]).includes(stored)) return stored as KybMime;
  return MIME_BY_EXT[(path.split('.').pop() ?? '').toLowerCase()] ?? null;
}

async function readFile(
  env: KybEnv, user: { Authorization: string; apikey: string }, row: KybRow, docType: KybReadDocType, claimed: StoredReading,
): Promise<Response> {
  const id = row.id;
  const ai = env.AI!;
  // the file, as the user may download it: the storage policies decide
  const path = row.file_path.split('/').map(encodeURIComponent).join('/');
  const fileRes = await fetch(`${env.SUPABASE_URL}/storage/v1/object/authenticated/kyb/${path}`, { headers: user });
  if (!fileRes.ok) {
    await fail(env, row, 'file_not_found');
    return json(404, { error: 'not_found', message: 'Fichier introuvable.' });
  }
  const mime = mimeOf(fileRes.headers.get('Content-Type'), row.file_path);
  if (!mime) {
    await fail(env, row, 'unsupported_type');
    return json(422, { error: 'unsupported_type', message: 'Format non pris en charge : envoyez un PDF ou une photo (JPEG, PNG).' });
  }
  // never more than KYB_MAX_BYTES in memory: the announced size first, then a capped read
  const announced = Number(fileRes.headers.get('Content-Length') ?? NaN);
  const bytes = Number.isFinite(announced) && announced > KYB_MAX_BYTES ? null : await readCapped(fileRes, KYB_MAX_BYTES);
  if (!bytes || bytes.length === 0) {
    await fileRes.body?.cancel().catch(() => {});
    await fail(env, row, 'too_large');
    return json(422, { error: 'too_large', message: 'Fichier vide ou trop lourd (10 Mo max).' });
  }
  if (bytes.length > CLAIRIC_MAX_BYTES) {
    await fail(env, row, 'too_large_to_read');
    return json(422, TOO_LARGE_TO_READ);
  }

  const today = new Date().toISOString().slice(0, 10);
  let parsed: ParsedKybReading | null;
  try {
    parsed = parseKybReading(docType, await ai.run(CLAIRIC_MODEL, kybClairicRequest(docType, bytes, mime, today)));
    if (!parsed) throw new Error('unexpected model output');
  } catch (err) {
    const message = errorText(err) || 'model error';
    console.error('[kyb] reading failed', id, message);
    await fail(env, row, message);
    return json(502, { error: 'read_failed', message: 'La lecture du document a échoué. Réessayez dans quelques minutes.' });
  }

  // the status describes the row as it will be: apply_kyb_reading keeps every value the user corrected, and those
  // are the ones the claim answered (a correction made since ended this reading: its result is then refused)
  const merged = withUserCorrections(docType, parsed, claimed);
  const status = kybReadingStatus(docType, merged.values, merged.fields, today);
  // a failure here is answered by readKyb, which also tries to mark the row 'failed'
  const stored = storedOf(await apply(env, row, parsed.values, parsed.fields, status, null));
  // the answer is the row as written (the values as the database cleaned them), with the status computed above
  return json(200, { status, values: stored?.values ?? merged.values, fields: stored?.fields ?? merged.fields });
}

/** The body of a response, or null as soon as it passes `max` bytes (the rest is not downloaded). */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/** The reading with the stored user-corrected values (and their stamps) in place of what the model read. */
function withUserCorrections(docType: KybReadDocType, parsed: ParsedKybReading, stored: StoredReading): { values: KybValues; fields: KybFieldMetas } {
  const values: KybValues = { ...parsed.values };
  const fields: KybFieldMetas = { ...parsed.fields };
  const storedFields = (isObject(stored.fields) ? stored.fields : {}) as KybFieldMetas;
  const storedValues = (isObject(stored.values) ? stored.values : {}) as KybValues;
  for (const k of KYB_FIELDS[docType]) {
    const meta = storedFields[k];
    if (meta?.source !== 'user') continue;
    values[k] = storedValues[k] ?? null;
    fields[k] = meta;
  }
  return { values, fields };
}

/** The /api/kyb routes, or null for any other path. */
export async function handleKyb(request: Request, env: KybEnv, url: URL): Promise<Response | null> {
  const m = ROUTE.exec(url.pathname);
  if (!m) return null;
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env.AI || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json(503, { error: 'not_configured', message: 'La lecture automatique n’est pas encore disponible.' });
  }
  try {
    return await readKyb(request, env, m[1]!);
  } catch (err) {
    console.error('[kyb] failed', errorText(err));
    return json(502, UNAVAILABLE);
  }
}
