// KYB documents of clients (PRO-176): rows in client_documents and files in
// the private Storage bucket « kyb » (supabase/migrations/20261118_client_documents.sql).
// The database stamps who uploaded and who checked; the app never sends them.
//
// Each new file is read automatically by the Worker (POST /api/kyb/:id/read, worker/kyb.ts,
// supabase/migrations/20261211_kyb_reading.sql), which writes the values read with their
// confidence; a user corrects a value with correctKybValue. Of a RIB, only the bank and the last
// 4 digits of the account are ever kept.

import { supabase } from '@/lib/supabase';
import { MOCK_TEAM } from '@/data';
import { authHeaders } from '@/lib/api/worker-auth';
import {
  KYB_DATE_KEYS, KYB_READ_STATUSES, isKybReadDocType, kybFieldKeys, kybReadingStatus, normaliseBankName, readingIsStale,
  type ClientDocument, type KybFieldKey, type KybFieldMeta, type KybFieldMetas, type KybReadStatus, type KybValue,
  type KybValues, type KybReadDocType,
} from '@/lib/kyb';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';
const BUCKET = 'kyb';

/** Largest file accepted, and the kinds (scans and PDFs). */
export const KYB_MAX_BYTES = 10 * 1024 * 1024;
export const KYB_ACCEPT = 'application/pdf,image/jpeg,image/png';

export function kybFileError(file: File): string | null {
  if (!KYB_ACCEPT.split(',').includes(file.type)) return 'Formats acceptés : PDF, JPG ou PNG.';
  if (file.size > KYB_MAX_BYTES) return 'Le fichier dépasse 10 Mo.';
  return null;
}

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

/** read_fields as stored → the app's metas (unknown sources dropped). */
function toReadFields(raw: unknown): KybFieldMetas {
  const out: KybFieldMetas = {};
  for (const [k, v] of Object.entries(asObject(raw))) {
    const m = asObject(v);
    if (m.source !== 'ocr' && m.source !== 'user') continue;
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const str = (x: unknown) => (typeof x === 'string' ? x : null);
    const meta: KybFieldMeta = { source: m.source, confidence: num(m.confidence), p_null: num(m.p_null), by: str(m.by), by_name: str(m.by_name), at: str(m.at) };
    // « Garder la fiche »: the record's value kept against this value (20261212_kyb_keep_record.sql)
    const kept = asObject(m.kept);
    if (typeof kept.value === 'string' && kept.value.trim()) {
      meta.kept = { value: kept.value, by: str(kept.by), by_name: str(kept.by_name), at: str(kept.at) };
    }
    out[k as KybFieldKey] = meta;
  }
  return out;
}

/** read_values as stored → the app's values (only text and numbers). */
function toReadValues(raw: unknown): KybValues {
  const out: KybValues = {};
  for (const [k, v] of Object.entries(asObject(raw))) {
    if (typeof v === 'string' || typeof v === 'number' || v === null) out[k as KybFieldKey] = v;
  }
  return out;
}

export function dbToClientDocument(row: Record<string, unknown>): ClientDocument {
  const s = (k: string) => (row[k] ? String(row[k]) : undefined);
  const readStatus = String(row.read_status ?? 'pending') as KybReadStatus;
  return {
    id: String(row.id), clientCode: String(row.client_code), docType: String(row.doc_type),
    filePath: String(row.file_path), fileName: String(row.file_name ?? ''),
    issuedOn: s('issued_on'), expiresOn: s('expires_on'),
    status: (row.status ?? 'pending') as ClientDocument['status'],
    uploadedByName: s('uploaded_by_name'), uploadedAt: s('uploaded_at'),
    verifiedByName: s('verified_by_name'), verifiedAt: s('verified_at'),
    readStatus: KYB_READ_STATUSES.includes(readStatus) ? readStatus : 'pending',
    readValues: toReadValues(row.read_values), readFields: toReadFields(row.read_fields),
    readAt: s('read_at'), readError: s('read_error'),
  };
}

// Demo mode: kept in memory, files as object URLs
const mockDocs: ClientDocument[] = [];
const mockFiles = new Map<string, string>();
const now = () => new Date().toISOString();

export async function fetchClientDocuments(orgId: string): Promise<ClientDocument[]> {
  if (MOCK) return [...mockDocs];
  const { data, error } = await supabase.from('client_documents').select('*').eq('org_id', orgId);
  if (error) throw error;
  return (data ?? []).map(r => dbToClientDocument(r as Record<string, unknown>));
}

/** Uploads a file and makes it the client's current document of that type (it then needs checking). */
export async function uploadClientDocument(
  orgId: string,
  input: { clientCode: string; docType: string; file: File; issuedOn?: string; expiresOn?: string },
): Promise<ClientDocument> {
  const err = kybFileError(input.file);
  if (err) throw new Error(err);
  const ext = (input.file.name.split('.').pop() || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '');
  const path = `${orgId}/${input.clientCode}/${input.docType}-${crypto.randomUUID()}.${ext}`;
  if (MOCK) {
    mockFiles.set(path, URL.createObjectURL(input.file));
    const i = mockDocs.findIndex(d => d.clientCode === input.clientCode && d.docType === input.docType);
    const doc: ClientDocument = {
      id: i >= 0 ? mockDocs[i].id : crypto.randomUUID(), clientCode: input.clientCode, docType: input.docType,
      filePath: path, fileName: input.file.name, issuedOn: input.issuedOn, expiresOn: input.expiresOn,
      status: 'pending', uploadedByName: MOCK_TEAM[0].name, uploadedAt: now(),
      readStatus: 'pending', readValues: {}, readFields: {},
    };
    if (i >= 0) mockDocs[i] = doc; else mockDocs.push(doc);
    startKybReading(doc);
    return doc;
  }
  const up = await supabase.storage.from(BUCKET).upload(path, input.file, { contentType: input.file.type, upsert: false });
  if (up.error) throw up.error;
  const { data, error } = await supabase
    .from('client_documents')
    .upsert({
      org_id: orgId, client_code: input.clientCode, doc_type: input.docType,
      file_path: path, file_name: input.file.name,
      issued_on: input.issuedOn || null, expires_on: input.expiresOn || null,
    }, { onConflict: 'org_id,client_code,doc_type' })
    .select()
    .single();
  if (error) {
    // Don't leave a file nobody points to (only admins may delete: best effort)
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    throw error;
  }
  const doc = dbToClientDocument(data as Record<string, unknown>);
  startKybReading(doc);
  return doc;
}

/**
 * Starts the automatic reading of a new file, in the background: the upload never fails because of it. Only for the
 * kinds of documents that are read (the Worker refuses the others).
 */
function startKybReading(doc: Pick<ClientDocument, 'id' | 'docType'>): void {
  if (!isKybReadDocType(doc.docType)) return;
  requestKybReading(doc.id).catch((err: unknown) => {
    // ids and messages only: never a value read
    console.warn('[kyb] reading not started:', doc.id, err instanceof Error ? err.message : String(err));
  });
}

export interface KybReadingResult {
  status: KybReadStatus;
  values: KybValues;
  fields: KybFieldMetas;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** What the demo « reads » for each type (a bank account: its last 4 digits only). */
const MOCK_READING: Record<KybReadDocType, KybValues> = {
  rccm: { denomination: 'KOSSI BTP', forme_juridique: 'SARL', rccm_number: 'BF-OUA-2019-B-1234', registered_on: '2019-03-12', siege: 'Ouaga 2000, Ouagadougou' },
  statuts: { capital: 1000000, gerant: 'KOSSI Ibrahim' },
  ifu: { ifu_number: '00012345B', regime: 'RSI', division_fiscale: 'DME Ouaga I' },
  asf: { issued_on: '2026-11-02', valid_until: '2027-02-01' },
  cnss: { issued_on: '2026-10-15', valid_until: null },
  cnib: { full_name: 'OUEDRAOGO Awa', id_number: 'B1234567', expires_on: '2031-05-31' },
  'cnib-gerant': { full_name: 'KOSSI Ibrahim', id_number: 'B7654321', expires_on: '2030-09-30' },
  rib: { bank_name: 'Coris Bank International', account_last4: '0421' },
};

/** How sure the demo « is » of a value: the IFU is read with a doubt, so the demo shows a value to compare. */
const MOCK_CONFIDENCE: Partial<Record<KybFieldKey, number>> = { ifu_number: 0.62 };

/** Asks the Worker to read the document now. Throws with the Worker's French message when it can't. */
export async function requestKybReading(id: string): Promise<KybReadingResult> {
  if (MOCK) {
    const d = mockDocs.find(x => x.id === id);
    if (!d) throw new Error('Document introuvable.');
    const keys = kybFieldKeys(d.docType);
    if (keys.length === 0) throw new Error('Ce type de document n’est pas lu automatiquement.');
    d.readStatus = 'reading';
    await sleep(800);
    // like apply_kyb_reading: never overwrite a value the user corrected
    const read = MOCK_READING[d.docType as KybReadDocType];
    for (const k of keys) {
      if (d.readFields[k]?.source === 'user') continue;
      d.readValues[k] = read[k] ?? null;
      d.readFields[k] = { source: 'ocr', confidence: MOCK_CONFIDENCE[k] ?? 0.92, p_null: 0.02, at: now() };
    }
    const today = now().slice(0, 10);
    d.readStatus = kybReadingStatus(d.docType, d.readValues, d.readFields, today);
    d.readAt = now();
    if (!d.issuedOn && typeof d.readValues.issued_on === 'string') d.issuedOn = d.readValues.issued_on;
    const until = d.docType === 'asf' || d.docType === 'cnss' ? d.readValues.valid_until : d.readValues.expires_on;
    if (!d.expiresOn && typeof until === 'string') d.expiresOn = until;
    return { status: d.readStatus, values: { ...d.readValues }, fields: { ...d.readFields } };
  }
  let res: Response;
  try {
    res = await fetch(`/api/kyb/${id}/read`, { method: 'POST', headers: await authHeaders() });
  } catch {
    throw new Error('Lecture automatique indisponible. Réessayez dans quelques minutes.');
  }
  const body = await res.json().catch(() => null) as (Partial<KybReadingResult> & { message?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.message || 'La lecture du document a échoué. Réessayez dans quelques minutes.');
  return { status: body.status ?? 'read', values: toReadValues(body.values), fields: toReadFields(body.fields) };
}

/** correctKybValue's error when the file was replaced since the user saw the value (the list must be fetched again). */
export const KYB_FILE_CHANGED_MESSAGE = 'Le fichier a été remplacé entre-temps : vérifiez les informations du nouveau fichier.';

/**
 * correctKybValue's error while the document is being read (another tab, or a reading started meanwhile): nothing is
 * written, since the reading's result would not count the correction. The list must be fetched again.
 */
export const KYB_READING_IN_PROGRESS_MESSAGE = 'Lecture en cours : réessayez dans un instant.';

/** keepKybRecord's error when the value read was corrected since the user saw it (the list must be fetched again). */
export const KYB_VALUE_CHANGED_MESSAGE = 'Cette information de la pièce a été corrigée entre-temps : vérifiez à nouveau la différence.';

const invalidMessage = (key: KybFieldKey) =>
  key === 'account_last4' ? 'Indiquez seulement les 4 derniers chiffres du compte.'
    : key === 'bank_name' ? 'Indiquez seulement le nom de la banque, sans numéro de compte.'
      : 'Valeur invalide.';

/**
 * Corrects (or confirms) one value read on a document. The database cleans it and stamps it « source: user » with
 * who and when; a later reading never overwrites it. A RIB's account takes its last 4 digits only. `filePath` is the
 * file the user looked at: when it has been replaced since, nothing is written (KYB_FILE_CHANGED_MESSAGE); nor while
 * the document is being read (KYB_READING_IN_PROGRESS_MESSAGE).
 */
export async function correctKybValue(id: string, key: KybFieldKey, value: KybValue, filePath: string): Promise<ClientDocument> {
  if (MOCK) {
    const d = mockDocs.find(x => x.id === id);
    if (!d) throw new Error('Document introuvable.');
    if (d.filePath !== filePath) throw new Error(KYB_FILE_CHANGED_MESSAGE);
    if (!kybFieldKeys(d.docType).includes(key)) throw new Error('Cette information ne concerne pas ce document.');
    if (d.readStatus === 'reading' && !readingIsStale(d.readStatus, d.readAt)) throw new Error(KYB_READING_IN_PROGRESS_MESSAGE);
    const clean = mockCleanKybValue(key, value);
    if (clean === undefined) throw new Error(invalidMessage(key));
    d.readValues = { ...d.readValues, [key]: clean };
    d.readFields = { ...d.readFields, [key]: { source: 'user', confidence: null, p_null: null, by_name: MOCK_TEAM[0].name, at: now() } };
    // like the database: a correction ends a stuck reading
    if (d.readStatus === 'reading') { d.readStatus = 'failed'; d.readError = 'superseded'; }
    return { ...d };
  }
  const { data, error } = await supabase.rpc('correct_kyb_value', { p_id: id, p_key: key, p_value: value, p_file_path: filePath });
  if (error) {
    if (error.message.includes('kyb_invalid_value')) throw new Error(invalidMessage(key));
    if (error.message.includes('kyb_file_changed')) throw new Error(KYB_FILE_CHANGED_MESSAGE);
    if (error.message.includes('kyb_reading_in_progress')) throw new Error(KYB_READING_IN_PROGRESS_MESSAGE);
    if (error.message.includes('kyb_not_allowed')) throw new Error('Vous ne pouvez pas modifier ce document.');
    throw error;
  }
  return dbToClientDocument(data as Record<string, unknown>);
}

/**
 * « Garder la fiche »: the client record's value is kept against the value read on the piece, for the whole team
 * (read_fields[key].kept, stamped by the database: kyb_keep_record in 20261212_kyb_keep_record.sql). The difference is
 * then no longer shown while the record holds that value. `readValue`: the value read the user looked at
 * (KYB_VALUE_CHANGED_MESSAGE when it was corrected since); `filePath`: the file the user looked at (KYB_FILE_CHANGED_MESSAGE
 * when it was replaced since); nothing is written while the piece is being read (KYB_READING_IN_PROGRESS_MESSAGE).
 */
export async function keepKybRecord(
  id: string, key: KybFieldKey, recordValue: string, readValue: string, filePath: string,
): Promise<ClientDocument> {
  if (MOCK) {
    const d = mockDocs.find(x => x.id === id);
    if (!d) throw new Error('Document introuvable.');
    if (d.filePath !== filePath) throw new Error(KYB_FILE_CHANGED_MESSAGE);
    const meta = d.readFields[key];
    const read = d.readValues[key];
    if (!kybFieldKeys(d.docType).includes(key) || !meta || read === null || read === undefined || read === '') {
      throw new Error('Cette information ne concerne pas ce document.');
    }
    if (String(read) !== readValue) throw new Error(KYB_VALUE_CHANGED_MESSAGE);
    if (d.readStatus === 'reading' && !readingIsStale(d.readStatus, d.readAt)) throw new Error(KYB_READING_IN_PROGRESS_MESSAGE);
    const value = recordValue.replace(/\s+/g, ' ').trim();
    if (!value || value.length > 1000) throw new Error('Cette information ne peut pas être gardée.');
    d.readFields = { ...d.readFields, [key]: { ...meta, kept: { value, by_name: MOCK_TEAM[0].name, at: now() } } };
    return { ...d, readFields: { ...d.readFields } };
  }
  const { data, error } = await supabase.rpc('kyb_keep_record', {
    p_id: id, p_key: key, p_record_value: recordValue, p_read_value: readValue, p_file_path: filePath,
  });
  if (error) {
    if (error.message.includes('kyb_file_changed')) throw new Error(KYB_FILE_CHANGED_MESSAGE);
    if (error.message.includes('kyb_value_changed')) throw new Error(KYB_VALUE_CHANGED_MESSAGE);
    if (error.message.includes('kyb_reading_in_progress')) throw new Error(KYB_READING_IN_PROGRESS_MESSAGE);
    if (error.message.includes('kyb_not_allowed')) throw new Error('Vous ne pouvez pas modifier ce document.');
    if (error.message.includes('kyb_invalid')) throw new Error('Cette information ne peut pas être gardée.');
    throw error;
  }
  return dbToClientDocument(data as Record<string, unknown>);
}

/**
 * Demo mode: a corrected value as the database stores it (kyb_clean_value in 20261211_kyb_reading.sql), or undefined
 * when the database would refuse it: dates as YYYY-MM-DD, the capital as a whole number, the account as 4 digits, a
 * bank name with no digit at all (« 0123 », « 01 », « 01/23 »).
 */
export function mockCleanKybValue(key: KybFieldKey, value: KybValue): KybValue | undefined {
  if (value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const v = String(value).replace(/\s+/g, ' ').trim();
  if (v === '') return null;
  if ((KYB_DATE_KEYS as readonly string[]).includes(key)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
    const date = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v ? v : undefined;
  }
  if (key === 'capital') return /^\d{1,15}$/.test(v) ? Number(v) : undefined;
  if (key === 'account_last4') return /^\d{4}$/.test(v) ? v : undefined;
  if (key === 'ifu_number') return v.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (key === 'bank_name') return normaliseBankName(v) ?? undefined;
  return v.slice(0, 200);
}

/** Vérifié / Refusé / back to « à vérifier » (admins and accountants; the database checks). */
export async function setClientDocumentStatus(orgId: string, id: string, status: ClientDocument['status']): Promise<ClientDocument> {
  if (MOCK) {
    const d = mockDocs.find(x => x.id === id);
    if (!d) throw new Error('Document introuvable');
    Object.assign(d, status === 'pending'
      ? { status, verifiedByName: undefined, verifiedAt: undefined }
      : { status, verifiedByName: MOCK_TEAM[0].name, verifiedAt: now() });
    return { ...d };
  }
  const { data, error } = await supabase.from('client_documents').update({ status }).eq('org_id', orgId).eq('id', id).select().single();
  if (error) throw error;
  const doc = dbToClientDocument(data as Record<string, unknown>);
  if (doc.status !== status) throw new Error('Seuls les administrateurs et comptables peuvent vérifier un document.');
  return doc;
}

export async function setClientDocumentDates(orgId: string, id: string, dates: { issuedOn?: string; expiresOn?: string }): Promise<ClientDocument> {
  if (MOCK) {
    const d = mockDocs.find(x => x.id === id);
    if (!d) throw new Error('Document introuvable');
    Object.assign(d, dates);
    return { ...d };
  }
  const { data, error } = await supabase.from('client_documents')
    .update({ issued_on: dates.issuedOn || null, expires_on: dates.expiresOn || null })
    .eq('org_id', orgId).eq('id', id).select().single();
  if (error) throw error;
  return dbToClientDocument(data as Record<string, unknown>);
}

/** Admins: removes the document and its file. */
export async function removeClientDocument(orgId: string, doc: ClientDocument): Promise<void> {
  if (MOCK) {
    const i = mockDocs.findIndex(x => x.id === doc.id);
    if (i >= 0) mockDocs.splice(i, 1);
    return;
  }
  const { data, error } = await supabase.from('client_documents').delete().eq('org_id', orgId).eq('id', doc.id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('Seuls les administrateurs peuvent supprimer un document.');
  const rm = await supabase.storage.from(BUCKET).remove([doc.filePath]);
  if (rm.error) console.warn('[removeClientDocument] file not removed:', rm.error.message);
}

/** A link to open the file for a minute (the bucket is private); with `downloadAs`, the browser saves it. */
export async function clientDocumentUrl(doc: Pick<ClientDocument, 'filePath'> & Partial<ClientDocument>, downloadAs?: string): Promise<string> {
  if (MOCK) {
    const url = mockFiles.get(doc.filePath);
    if (!url) throw new Error('Fichier introuvable');
    return url;
  }
  const { data, error } = await supabase.storage.from(BUCKET)
    .createSignedUrl(doc.filePath, 60, downloadAs ? { download: downloadAs } : undefined);
  if (error || !data) throw error ?? new Error('Lien indisponible');
  return data.signedUrl;
}
