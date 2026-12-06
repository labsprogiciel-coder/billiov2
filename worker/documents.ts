// The Coffre's automatic reading of a document (PRO-193).
//
//   POST /api/documents/:id/read  reads the document's file with Workers AI (@cf/cloudflare/clairic) and stores
//                                 what was read, with a confidence per field, on public.documents
//
// The row and the file are fetched WITH THE USER'S TOKEN, so RLS and the storage policies decide who may have a
// document read (members only reach their own documents), and can_request_document_reading (asked with that token)
// refuses a user who could not change the row (observers). A reading starts only on a document not read yet, or
// whose reading is stuck (apply_document_reading enforces the same rule, so two requests never both run the model). The result is written by apply_document_reading, a
// function granted to service_role only: a browser can never forge a confidence, and the function never
// overwrites a value the user corrected. Linking the document to a client or an invoice is done by the app.
//
// No Cloudflare global types here: src/lib/tests/documents-worker.test.ts imports this file and is type-checked
// by tsconfig.app.json.

import { z } from 'zod';
import { serviceRpc, userHeaders } from './supabase';
import {
  AMOUNT_KEYS, FIELD_KEYS, mayStartReading, normaliseIfu, normaliseKind, readingStatus,
  type FieldKey, type FieldMeta, type FieldMetas, type ReadValues,
} from './vault-rules';

/** The part of the Workers AI binding this file uses. */
export interface AiRunner {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface DocumentsEnv {
  /** Public Supabase project URL (wrangler.toml [vars]) */
  SUPABASE_URL: string;
  /** Secret: Supabase service role key, for the server-side functions only */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Workers AI binding (wrangler.toml [ai]) */
  AI?: AiRunner;
}

export const CLAIRIC_MODEL = '@cf/cloudflare/clairic';
/** The bucket's own limit (supabase/migrations/20261209_document_vault.sql). */
export const VAULT_MAX_BYTES = 10 * 1024 * 1024;
/** Clairic's limit per embedded file. */
export const CLAIRIC_MAX_BYTES = 4 * 1024 * 1024;
export const VAULT_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;

const ROUTE = /^\/api\/documents\/([0-9a-f-]{36})\/read$/;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// ---- the model's request -----------------------------------------------------------------------------------------

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Field specs follow Clairic's input schema: a key the field's type does not take is rejected, so each spec only
// uses keys valid for its type. Amounts and the date must be printed on the document (source_only): the model
// never computes or guesses them.
const AMOUNT = (what: string) => ({
  type: 'number', integer: true, minimum: 0, unit: 'XOF', source_only: true,
  instructions: `${what}, en F CFA, tel qu’imprimé sur la pièce (Burkina Faso, TVA 18 %)`,
});

export const CLAIRIC_FIELDS: Record<FieldKey, Record<string, unknown>> = {
  kind: {
    type: 'enum',
    enum: ['recu', 'facture_fournisseur', 'releve', 'contrat', 'attestation', 'autre'],
    instructions: 'Type de pièce : recu (reçu, ticket de caisse), facture_fournisseur (facture reçue d’un fournisseur), releve (relevé bancaire ou de compte), contrat, attestation (attestation, certificat), autre.',
  },
  doc_date: { type: 'date', source_only: true, instructions: 'Date du document' },
  doc_number: { type: 'text', maxLength: 60, instructions: 'Numéro de facture ou de reçu' },
  supplier_name: { type: 'text', maxLength: 200, instructions: 'Nom de l’entreprise qui a émis la pièce (le fournisseur), pas celui du client' },
  // lenient on purpose: « IFU : 0012 3456 X » is accepted, normaliseIfu() cleans it
  supplier_ifu: { type: 'text', pattern: '^\\D*(?:\\d[\\s.-]?){8}[A-Za-z]$', maxLength: 30, instructions: 'IFU de l’émetteur (8 chiffres et une lettre)' },
  amount_ht: AMOUNT('Montant hors taxes'),
  amount_tva: AMOUNT('Montant de la TVA'),
  amount_ttc: AMOUNT('Montant total TTC à payer'),
};

/** An embedded file, as a data URL (Clairic takes no remote URLs). */
export const dataUrl = (bytes: Uint8Array, mime: string) => `data:${mime};base64,${toBase64(bytes)}`;

/** The input of env.AI.run('@cf/cloudflare/clairic', …) for one file. `todayIso` is YYYY-MM-DD. */
export function clairicRequest(bytes: Uint8Array, mime: string, todayIso: string): Record<string, unknown> {
  const file = dataUrl(bytes, mime);
  return {
    model: 'clairic',
    // Empty: the answers come from the attached file. Text answers are spans of the state, so a context sentence
    // here could be returned as a supplier name; the context lives in the field instructions instead.
    state: '',
    reference_date: todayIso,
    fields: CLAIRIC_FIELDS,
    ...(mime === 'application/pdf' ? { documents: [file] } : { images: [file] }),
  };
}

// ---- the model's answer ------------------------------------------------------------------------------------------

const Answer = z.object({
  value: z.unknown().optional(),
  confidence: z.number().nullable().optional(),
  p_null: z.number().nullable().optional(),
});
export type ClairicAnswer = z.infer<typeof Answer>;
const NamedAnswer = Answer.extend({ field: z.string().optional(), name: z.string().optional(), key: z.string().optional() });
const Answers = z.union([z.record(z.string(), Answer), z.array(NamedAnswer)]);

export interface ParsedReading {
  values: Required<ReadValues>;
  fields: Partial<Record<FieldKey, Pick<FieldMeta, 'source' | 'confidence' | 'p_null'>>>;
}

/** « 125 000 F », « 125.000 », 125000.4 → 125000 (whole F CFA); anything else → null. */
export function toAmount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  if (typeof v !== 'string') return null;
  let s = v.replace(/[\s\u00a0\u202f]/g, '').replace(/(FCFA|CFA|XOF|F)$/i, '');
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  else s = s.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s));
}

/** « 2026-11-03 », « 2026-11-03T00:00:00Z », « 03/11/2026 » → 2026-11-03; anything else → null. */
export function toDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let y: string, m: string, d: string;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const fr = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (iso) { y = iso[1]!; m = iso[2]!; d = iso[3]!; }
  else if (fr) { y = fr[3]!; m = fr[2]!.padStart(2, '0'); d = fr[1]!.padStart(2, '0'); }
  else return null;
  const date = new Date(`${y}-${m}-${d}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === `${y}-${m}-${d}` ? `${y}-${m}-${d}` : null;
}

/** Trimmed text on one line (200 characters at most), or null. */
export function toText(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/\s+/g, ' ');
  return s ? s.slice(0, 200) : null;
}

function valueOf(key: FieldKey, raw: unknown): string | number | null {
  if (raw === null || raw === undefined) return null;
  switch (key) {
    case 'kind': { const t = toText(raw); return t ? normaliseKind(t) : null; }
    case 'doc_date': return toDate(raw);
    case 'supplier_ifu': { const t = toText(raw); return t ? normaliseIfu(t) || null : null; }
    case 'amount_ht': case 'amount_tva': case 'amount_ttc': return toAmount(raw);
    default: return toText(raw);
  }
}

/**
 * The model's answers by field key (`{answers: {…}}`, `{result: {answers: …}}`, or a list of named answers), or null
 * when the output is not an answer at all. Shared with the KYB reading (worker/kyb.ts).
 */
export function clairicAnswers(output: unknown): Partial<Record<string, ClairicAnswer>> | null {
  const root = (output && typeof output === 'object' ? output : {}) as Record<string, unknown>;
  const nested = (root.result && typeof root.result === 'object' ? root.result : {}) as Record<string, unknown>;
  const parsed = Answers.safeParse(root.answers ?? nested.answers);
  if (!parsed.success) return null;
  return Array.isArray(parsed.data)
    ? Object.fromEntries(parsed.data.map((a) => [a.field ?? a.name ?? a.key ?? '', a]))
    : parsed.data;
}

/**
 * The model's output → the values to store and their confidence. A value is null when it was not read, or when
 * the model thinks it is probably not on the document (p_null > 0.5). Null when the output is not an answer at all.
 */
export function parseClairic(output: unknown): ParsedReading | null {
  const answers = clairicAnswers(output);
  if (!answers) return null;

  const values = Object.fromEntries(FIELD_KEYS.map((k) => [k, null])) as unknown as Required<ReadValues>;
  const fields: ParsedReading['fields'] = {};
  for (const key of FIELD_KEYS) {
    const a = answers[key];
    if (!a) continue;
    const confidence = a.confidence ?? null;
    const pNull = a.p_null ?? null;
    const absent = pNull !== null && pNull > 0.5;
    (values as Record<FieldKey, unknown>)[key] = absent ? null : valueOf(key, a.value);
    fields[key] = { source: 'ocr', confidence, p_null: pNull };
  }
  return { values, fields };
}

// ---- the route ---------------------------------------------------------------------------------------------------

interface DocumentRow extends ReadValues {
  id: string; org_id: string; file_path: string; mime_type: string; size_bytes: number;
  read_status: string; read_at: string | null; fields: unknown;
}

const ROW_COLUMNS = `id,org_id,file_path,mime_type,size_bytes,read_status,read_at,fields,${FIELD_KEYS.join(',')}`;

const apply = (env: DocumentsEnv, id: string, values: Record<string, unknown>, fields: Record<string, unknown>, status: string, error: string | null) =>
  serviceRpc<unknown>(env, 'apply_document_reading', { p_id: id, p_values: values, p_fields: fields, p_status: status, p_error: error });

const NOT_REREADABLE = { error: 'already_read', message: 'Ce document est déjà lu, ou sa lecture est en cours.' };
const UNAVAILABLE = { error: 'unavailable', message: 'Lecture automatique indisponible. Réessayez dans quelques minutes.' };

async function readDocument(request: Request, env: DocumentsEnv, id: string): Promise<Response> {
  const user = userHeaders(request);
  if (!user) return json(401, { error: 'not_signed_in', message: 'Reconnectez-vous pour lancer la lecture.' });

  // the row, as the user sees it: RLS decides
  const rowRes = await fetch(
    `${env.SUPABASE_URL}/rest/v1/documents?id=eq.${id}&select=${ROW_COLUMNS}`,
    { headers: { ...user, Accept: 'application/vnd.pgrst.object+json' } },
  );
  if (rowRes.status !== 200) return json(404, { error: 'not_found', message: 'Document introuvable.' });
  const row = { ...((await rowRes.json()) as DocumentRow), id };

  // seeing the row is not enough: the reading rewrites it with the service role, so the user must be able to change it
  const canRes = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/can_request_document_reading`, {
    method: 'POST',
    headers: { ...user, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_id: id }),
  });
  if (!canRes.ok || (await canRes.json().catch(() => false)) !== true) {
    return json(403, { error: 'forbidden', message: 'Vous ne pouvez pas lancer la lecture de ce document.' });
  }
  if (!mayStartReading(row.read_status, row.read_at)) return json(409, NOT_REREADABLE);

  if (!(VAULT_MIME_TYPES as readonly string[]).includes(row.mime_type)) {
    return json(422, { error: 'unsupported_type', message: 'Format non pris en charge : envoyez un PDF ou une photo (JPEG, PNG, WebP).' });
  }
  if (!(row.size_bytes > 0) || row.size_bytes > VAULT_MAX_BYTES) {
    return json(422, { error: 'too_large', message: 'Fichier trop lourd (10 Mo max).' });
  }
  if (row.size_bytes > CLAIRIC_MAX_BYTES) {
    return json(422, { error: 'too_large_to_read', message: 'Fichier trop lourd pour la lecture automatique (4 Mo max).' });
  }

  try {
    await apply(env, id, {}, {}, 'reading', null);
  } catch (err) {
    // another request started it first (the database checks the state under a row lock)
    if (err instanceof Error && err.message.includes('document_not_rereadable')) return json(409, NOT_REREADABLE);
    console.error('[documents] reading not started', id, err);
    return json(502, UNAVAILABLE);
  }

  try {
    return await readFile(env, user, row);
  } catch (err) {
    // whatever broke after the row was marked 'reading', it must not stay 'reading'
    console.error('[documents] reading failed', id, err);
    await apply(env, id, {}, {}, 'failed', 'unexpected error').catch((e) => console.error('[documents] status not saved', id, e));
    return json(502, UNAVAILABLE);
  }
}

async function readFile(env: DocumentsEnv, user: { Authorization: string; apikey: string }, row: DocumentRow): Promise<Response> {
  const id = row.id;
  const ai = env.AI!;
  // the file, as the user may download it: the storage policies decide
  const path = row.file_path.split('/').map(encodeURIComponent).join('/');
  const fileRes = await fetch(`${env.SUPABASE_URL}/storage/v1/object/authenticated/documents/${path}`, { headers: user });
  if (!fileRes.ok) {
    await apply(env, id, {}, {}, 'failed', 'file_not_found').catch((err) => console.error('[documents] status not saved', id, err));
    return json(404, { error: 'not_found', message: 'Fichier introuvable.' });
  }
  const bytes = new Uint8Array(await fileRes.arrayBuffer());
  if (bytes.length > CLAIRIC_MAX_BYTES) {
    await apply(env, id, {}, {}, 'failed', 'too_large').catch((err) => console.error('[documents] status not saved', id, err));
    return json(422, { error: 'too_large_to_read', message: 'Fichier trop lourd pour la lecture automatique (4 Mo max).' });
  }

  const today = new Date().toISOString().slice(0, 10);
  let parsed: ParsedReading | null;
  try {
    parsed = parseClairic(await ai.run(CLAIRIC_MODEL, clairicRequest(bytes, row.mime_type, today)));
    if (!parsed) throw new Error('unexpected model output');
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 200) || 'model error';
    console.error('[documents] reading failed', id, message);
    await apply(env, id, {}, {}, 'failed', message).catch((e) => console.error('[documents] status not saved', id, e));
    return json(502, { error: 'read_failed', message: 'La lecture du document a échoué. Réessayez dans quelques minutes.' });
  }

  // the status describes the row as it will be: apply_document_reading keeps every value the user corrected
  const merged = withUserCorrections(parsed, row);
  const status = readingStatus(merged.values, merged.fields, today);
  // a failure here is answered 502 by readDocument, which also tries to mark the row 'failed'
  await apply(env, id, parsed.values as unknown as Record<string, unknown>, parsed.fields, status, null);
  return json(200, { status, values: merged.values, fields: merged.fields });
}

/** The reading with the row's user-corrected values (and their stamps) in place of what the model read. */
function withUserCorrections(parsed: ParsedReading, row: DocumentRow): { values: Required<ReadValues>; fields: FieldMetas } {
  const values: Record<FieldKey, unknown> = { ...parsed.values };
  const fields: FieldMetas = { ...parsed.fields };
  const stored = (row.fields && typeof row.fields === 'object' ? row.fields : {}) as FieldMetas;
  for (const k of FIELD_KEYS) {
    const meta = stored[k];
    if (meta?.source !== 'user') continue;
    const v = row[k] ?? null;
    // PostgREST may send a numeric as a string
    values[k] = (AMOUNT_KEYS as readonly string[]).includes(k) && typeof v === 'string' ? Number(v) : v;
    fields[k] = meta;
  }
  return { values: values as Required<ReadValues>, fields };
}

/** The /api/documents routes, or null for any other path. */
export async function handleDocuments(request: Request, env: DocumentsEnv, url: URL): Promise<Response | null> {
  const m = ROUTE.exec(url.pathname);
  if (!m) return null;
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!env.AI || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json(503, { error: 'not_configured', message: 'La lecture automatique n’est pas encore disponible.' });
  }
  try {
    return await readDocument(request, env, m[1]!);
  } catch (err) {
    console.error('[documents] failed', err);
    return json(502, UNAVAILABLE);
  }
}
