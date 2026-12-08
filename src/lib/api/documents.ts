// The Coffre's documents (PRO-193): rows in public.documents and files in the private Storage bucket « documents »
// (supabase/migrations/20261209_document_vault.sql). The automatic reading runs in the Worker
// (POST /api/documents/:id/read, worker/documents.ts), which writes the values read with their confidence.
// The database stamps who uploaded and who corrected; the app never sends them, nor any confidence.
//
// Deleting puts a document in the « Corbeille » for 15 days (20261214_document_trash.sql): trashDocument and
// restoreDocument; fetchTrash lists it for owners and admins, and first removes the files of the documents
// whose 15 days are over (the database erases the rows and queues their files: only the Storage API removes
// a file). Nothing deletes a row directly any more.
//
// Demo mode (VITE_MOCK_AUTH): documents kept in memory, files as object URLs, and a fake reading after ~800 ms
// that gives plausible values with one amount read with a low confidence, so « corrigez-le » shows.

import { supabase } from '@/lib/supabase';
import { MOCK_TEAM } from '@/data';
import { authHeaders } from '@/lib/api/worker-auth';
import {
  DOC_KINDS, FIELD_KEYS, LINK_KEYS, LINK_COLUMN, applyPatch, documentRefusal, insertLinks, readValues, readingStatus, safeFileName,
  titleFromFileName, vaultFileError,
  type DocKind, type DocumentPatch, type FieldKey, type FieldMeta, type FieldMetas, type ReadStatus,
  type ReadValues, type VaultDocument, type VaultLink, type VaultLinks,
} from '@/lib/vault';
import { trashRefusal, type TrashedDocument } from '@/lib/vault-trash';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

/** A refusal of the documents table's checks becomes an Error with its French message; anything else is kept. */
function asUserError(error: unknown): unknown {
  const message = documentRefusal(error) ?? trashRefusal(error);
  return message ? new Error(message, { cause: error }) : error;
}
const BUCKET = 'documents';

const READ_STATUSES: ReadStatus[] = ['pending', 'reading', 'read', 'to_check', 'unreadable', 'failed'];

function toFields(raw: unknown): FieldMetas {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: FieldMetas = {};
  for (const k of FIELD_KEYS) {
    const m = (raw as Record<string, unknown>)[k];
    if (!m || typeof m !== 'object') continue;
    const r = m as Record<string, unknown>;
    out[k] = {
      source: r.source === 'user' ? 'user' : 'ocr',
      confidence: typeof r.confidence === 'number' ? r.confidence : null,
      p_null: typeof r.p_null === 'number' ? r.p_null : null,
      by: typeof r.by === 'string' ? r.by : null,
      by_name: typeof r.by_name === 'string' ? r.by_name : null,
      at: typeof r.at === 'string' ? r.at : null,
    };
  }
  return out;
}

export function dbToDocument(row: Record<string, unknown>): VaultDocument {
  const s = (k: string) => (row[k] !== null && row[k] !== undefined && row[k] !== '' ? String(row[k]) : undefined);
  const n = (k: string) => (row[k] !== null && row[k] !== undefined && row[k] !== '' ? Number(row[k]) : undefined);
  const links: VaultLinks = {};
  for (const k of LINK_KEYS) { const v = s(LINK_COLUMN[k]); if (v) links[k] = v; }
  const kind = String(row.kind ?? 'autre');
  const status = String(row.read_status ?? 'pending') as ReadStatus;
  return {
    id: String(row.id),
    kind: (DOC_KINDS as readonly string[]).includes(kind) ? kind as DocKind : 'autre',
    title: String(row.title ?? ''),
    fileName: String(row.file_name ?? ''),
    filePath: String(row.file_path ?? ''),
    mimeType: String(row.mime_type ?? ''),
    sizeBytes: Number(row.size_bytes ?? 0),
    docDate: s('doc_date')?.slice(0, 10), docNumber: s('doc_number'),
    supplierName: s('supplier_name'), supplierIfu: s('supplier_ifu'),
    amountHt: n('amount_ht'), amountTva: n('amount_tva'), amountTtc: n('amount_ttc'),
    fields: toFields(row.fields),
    readStatus: READ_STATUSES.includes(status) ? status : 'pending',
    readAt: s('read_at'), readError: s('read_error'),
    links,
    uploadedBy: s('uploaded_by'), uploadedByName: s('uploaded_by_name'),
    uploadedAt: String(row.uploaded_at ?? ''),
    source: 'vault',
  };
}

/** A row of the trash (list_trashed_documents). */
export function dbToTrashed(row: Record<string, unknown>): TrashedDocument {
  return { ...dbToDocument(row), deletedAt: String(row.deleted_at ?? '') };
}

// ---- demo mode ---------------------------------------------------------------------------------------------------

const mockFiles = new Map<string, string>();
const mockNow = () => new Date().toISOString();
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const ocr = (confidence: number): FieldMeta => ({ source: 'ocr', confidence, p_null: 0.01, by: null, by_name: null, at: mockNow() });

/** A drawn receipt, so the demo's preview has something to show. */
function mockPicture(lines: string[]): string {
  const text = lines.map((l, i) =>
    `<text x="24" y="${48 + i * 30}" font-family="monospace" font-size="${i === 0 ? 20 : 15}" fill="#222">${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="${80 + lines.length * 30}"><rect width="100%" height="100%" fill="#fdfcf7"/>${text}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function mockSeed(): VaultDocument[] {
  const base = { mimeType: 'image/png', sizeBytes: 182_000, source: 'vault' as const, uploadedBy: 'demo-issa', uploadedByName: MOCK_TEAM[2]?.name };
  const docs: VaultDocument[] = [
    {
      ...base, id: crypto.randomUUID(), kind: 'facture_fournisseur', title: 'Facture BurkinaFarm juin',
      fileName: 'facture-burkinafarm.png', filePath: 'mock-org/seed-1-facture-burkinafarm.png',
      docDate: '2026-06-08', docNumber: 'BL FRN-0462', supplierName: 'BurkinaFarm SARL', supplierIfu: '00045678D',
      amountHt: 600000, amountTva: 108000, amountTtc: 708000,
      fields: { kind: ocr(0.97), doc_date: ocr(0.95), doc_number: ocr(0.93), supplier_name: ocr(0.96), supplier_ifu: ocr(0.9), amount_ht: ocr(0.94), amount_tva: ocr(0.92), amount_ttc: ocr(0.96) },
      readStatus: 'read', readAt: daysAgo(6), links: { supplierBillId: 'BILL-001' }, uploadedAt: daysAgo(6),
    },
    {
      ...base, id: crypto.randomUUID(), kind: 'recu', title: 'Reçu carburant',
      fileName: 'recu-carburant.jpg', filePath: 'mock-org/seed-2-recu-carburant.jpg', mimeType: 'image/jpeg',
      docDate: '2026-11-28', docNumber: 'T-88213', supplierName: 'Station Ouaga 2000',
      amountTtc: 35000,
      fields: { kind: ocr(0.95), doc_date: ocr(0.91), doc_number: ocr(0.88), supplier_name: ocr(0.86), amount_ttc: ocr(0.61) },
      readStatus: 'to_check', readAt: daysAgo(2), links: {}, uploadedAt: daysAgo(2),
      uploadedBy: 'mock-user', uploadedByName: MOCK_TEAM[0]?.name,
    },
    {
      ...base, id: crypto.randomUUID(), kind: 'releve', title: 'Relevé bancaire octobre',
      fileName: 'releve-octobre.png', filePath: 'mock-org/seed-3-releve-octobre.png',
      docDate: '2026-10-31', supplierName: 'Coris Bank International',
      fields: { kind: ocr(0.98), doc_date: ocr(0.97), supplier_name: ocr(0.95) },
      readStatus: 'read', readAt: daysAgo(20), links: {}, uploadedAt: daysAgo(20),
    },
  ];
  mockFiles.set(docs[0]!.filePath, mockPicture(['BurkinaFarm SARL', 'IFU 00045678D', 'Facture BL FRN-0462', 'du 08/06/2026', 'Total HT    600 000', 'TVA 18 %    108 000', 'Total TTC   708 000 F']));
  mockFiles.set(docs[1]!.filePath, mockPicture(['Station Ouaga 2000', 'Ticket T-88213', '28/11/2026 08:42', 'Gasoil  45 L', 'TOTAL   35 OOO F']));
  mockFiles.set(docs[2]!.filePath, mockPicture(['Coris Bank International', 'Relevé de compte', 'Période : octobre 2026', 'Solde au 31/10/2026']));
  return docs;
}

let mockDocs: VaultDocument[] | null = null;
const mockTrash: TrashedDocument[] = [];
const mockList = () => (mockDocs ??= mockSeed());
const mockStamp = (): FieldMeta => ({ source: 'user', confidence: null, p_null: null, by: 'mock-user', by_name: MOCK_TEAM[0]?.name ?? null, at: mockNow() });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** What the demo « reads », in turn. */
let mockReads = 0;
const MOCK_READINGS: { values: ReadValues; confidence: Partial<Record<FieldKey, number>> }[] = [
  {
    values: { kind: 'facture_fournisseur', doc_date: '2026-06-03', doc_number: 'BL FRN-0461', supplier_name: 'Sahel Office', supplier_ifu: '00056789E', amount_ht: 250000, amount_tva: 45000, amount_ttc: 295000 },
    confidence: { amount_tva: 0.64 },
  },
  {
    values: { kind: 'recu', doc_date: null, doc_number: 'R-2026-0412', supplier_name: 'Librairie Jeunesse d’Afrique', supplier_ifu: null, amount_ht: null, amount_tva: null, amount_ttc: 18500 },
    confidence: {},
  },
  {
    values: { kind: 'facture_fournisseur', doc_date: null, doc_number: 'F2026-118734', supplier_name: 'SONABEL', supplier_ifu: '00001234X', amount_ht: 84746, amount_tva: 15254, amount_ttc: 100000 },
    confidence: { amount_ttc: 0.58 },
  },
];

function mockReading(): { values: Required<ReadValues>; fields: FieldMetas } {
  const r = MOCK_READINGS[mockReads++ % MOCK_READINGS.length]!;
  const values = { ...r.values, doc_date: r.values.doc_date ?? new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10) } as Required<ReadValues>;
  const fields: FieldMetas = {};
  for (const k of FIELD_KEYS) if (values[k] !== null && values[k] !== undefined) fields[k] = ocr(r.confidence[k] ?? 0.9 + (k.length % 9) / 100);
  return { values, fields };
}

// ---- reads -------------------------------------------------------------------------------------------------------

/** The organisation's documents the user may see (RLS: members get their own and those of their records). */
export async function fetchDocuments(orgId: string): Promise<VaultDocument[]> {
  if (MOCK) return mockList().map(d => ({ ...d }));
  const { data, error } = await supabase.from('documents').select('*').eq('org_id', orgId).order('uploaded_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(r => dbToDocument(r as Record<string, unknown>));
}

export async function fetchDocument(orgId: string, id: string): Promise<VaultDocument | null> {
  if (MOCK) { const d = mockList().find(x => x.id === id); return d ? { ...d } : null; }
  const { data, error } = await supabase.from('documents').select('*').eq('org_id', orgId).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? dbToDocument(data as Record<string, unknown>) : null;
}

// ---- writes ------------------------------------------------------------------------------------------------------

/**
 * Stores the file and its row; the database starts it unread. Removes the file when the row can't be saved.
 * With `link`, the document is linked to that record from the start (an import from a client record).
 */
export async function uploadDocument(orgId: string, file: File, link?: VaultLink): Promise<VaultDocument> {
  const err = vaultFileError(file);
  if (err) throw new Error(err);
  const path = `${orgId}/${crypto.randomUUID()}-${safeFileName(file.name)}`;
  const row = {
    org_id: orgId, kind: 'autre', title: titleFromFileName(file.name),
    file_path: path, file_name: file.name, mime_type: file.type, size_bytes: file.size,
    ...insertLinks(link),
  };
  if (MOCK) {
    mockFiles.set(path, URL.createObjectURL(file));
    const doc: VaultDocument = {
      id: crypto.randomUUID(), kind: 'autre', title: row.title, fileName: file.name, filePath: path,
      mimeType: file.type, sizeBytes: file.size, fields: {}, readStatus: 'pending', links: link ? { [link.key]: link.id } : {},
      uploadedBy: 'mock-user', uploadedByName: MOCK_TEAM[0]?.name, uploadedAt: mockNow(), source: 'vault',
    };
    mockList().unshift(doc);
    return { ...doc };
  }
  const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (up.error) throw up.error;
  const { data, error } = await supabase.from('documents').insert(row).select().single();
  if (error) {
    // Don't leave a file nobody points to (only admins may delete files: best effort)
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    throw asUserError(error);
  }
  return dbToDocument(data as Record<string, unknown>);
}

export interface ReadingResult {
  status: ReadStatus;
  values: ReadValues;
  fields: FieldMetas;
}

/** Asks the Worker to read the document now. Throws with the Worker's French message when it can't. */
export async function requestReading(id: string): Promise<ReadingResult> {
  if (MOCK) {
    const d = mockList().find(x => x.id === id);
    if (!d) throw new Error('Document introuvable.');
    d.readStatus = 'reading';
    await sleep(800);
    const { values, fields } = mockReading();
    const patch: DocumentPatch = {};
    // like apply_document_reading: never overwrite a value the user corrected
    for (const k of FIELD_KEYS) if (d.fields[k]?.source !== 'user') (patch as Record<string, unknown>)[k] = values[k];
    const read = applyPatch(d, patch, ocr(0.9));
    for (const k of FIELD_KEYS) if (d.fields[k]?.source !== 'user' && fields[k]) read.fields[k] = fields[k];
    const today = new Date().toISOString().slice(0, 10);
    const status = readingStatus(readValues(read), read.fields, today);
    Object.assign(d, read, { readStatus: status, readAt: mockNow(), readError: undefined });
    return { status, values, fields };
  }
  let res: Response;
  try {
    res = await fetch(`/api/documents/${id}/read`, { method: 'POST', headers: await authHeaders() });
  } catch {
    throw new Error('Lecture automatique indisponible. Réessayez dans quelques minutes.');
  }
  const body = await res.json().catch(() => null) as (ReadingResult & { message?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.message || 'La lecture du document a échoué. Réessayez dans quelques minutes.');
  return { status: body.status, values: body.values ?? {}, fields: toFields(body.fields) };
}

/**
 * Corrects values, the title or the links, or marks a document to check as read. The database stamps each
 * corrected value « source: user » with who and when. Returns null when the document is no longer visible to
 * the user afterwards (a member unlinking it from their own record).
 */
export async function updateDocument(orgId: string, id: string, patch: DocumentPatch): Promise<VaultDocument | null> {
  if (MOCK) {
    const list = mockList();
    const i = list.findIndex(x => x.id === id);
    if (i < 0) throw new Error('Document introuvable.');
    list[i] = applyPatch(list[i]!, patch, mockStamp());
    return { ...list[i]! };
  }
  const { data, error } = await supabase.from('documents').update(patch).eq('org_id', orgId).eq('id', id).select();
  if (error) throw asUserError(error);
  if (!data?.length) {
    const onlyLinks = Object.keys(patch).every(k => (Object.values(LINK_COLUMN) as string[]).includes(k));
    if (onlyLinks) return null;
    throw new Error('Vous ne pouvez pas modifier ce document.');
  }
  return dbToDocument(data[0] as Record<string, unknown>);
}

/** Owners and admins: puts the document in the trash (15 days). Returns when it was put there. */
export async function trashDocument(orgId: string, id: string): Promise<string> {
  if (MOCK) {
    const list = mockList();
    const i = list.findIndex(x => x.id === id);
    if (i < 0) throw new Error('Ce document est introuvable : il a peut-être déjà été supprimé.');
    const [doc] = list.splice(i, 1);
    const deletedAt = mockNow();
    mockTrash.unshift({ ...doc!, deletedAt });
    return deletedAt;
  }
  const { data, error } = await supabase.rpc('trash_document', { p_id: id });
  if (error) throw asUserError(error);
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row || String(row.org_id) !== orgId || !row.deleted_at) throw new Error('Le document n’a pas été supprimé. Réessayez.');
  return String(row.deleted_at);
}

/** Owners and admins: takes a document back from the trash, as it was. */
export async function restoreDocument(orgId: string, id: string): Promise<VaultDocument> {
  if (MOCK) {
    const i = mockTrash.findIndex(x => x.id === id);
    if (i < 0) throw new Error('Ce document est introuvable : il a peut-être déjà été supprimé.');
    const doc: VaultDocument & { deletedAt?: string } = { ...mockTrash.splice(i, 1)[0]! };
    delete doc.deletedAt;
    mockList().unshift(doc);
    return { ...doc };
  }
  const { data, error } = await supabase.rpc('restore_document', { p_id: id });
  if (error) throw asUserError(error);
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row || String(row.org_id) !== orgId || row.deleted_at) throw new Error('Le document n’a pas été restauré. Réessayez.');
  return dbToDocument(row);
}

/**
 * Owners and admins: removes the files of the documents erased after their 15 days (best effort: a file
 * that can't be removed stays queued for the next time), then lists the trash, newest first.
 */
export async function fetchTrash(orgId: string): Promise<TrashedDocument[]> {
  if (MOCK) return mockTrash.map(d => ({ ...d }));
  await removePurgedFiles(orgId).catch(err => console.warn('[fetchTrash] files of erased documents not removed:', err));
  const { data, error } = await supabase.rpc('list_trashed_documents', { p_org: orgId });
  if (error) throw error;
  return ((data ?? []) as Record<string, unknown>[]).map(dbToTrashed);
}

async function removePurgedFiles(orgId: string): Promise<void> {
  const { data, error } = await supabase.rpc('purge_trashed_documents', { p_org: orgId });
  if (error) throw error;
  const paths = ((data ?? []) as unknown[]).map(String).filter(p => p.startsWith(`${orgId}/`));
  if (!paths.length) return;
  const rm = await supabase.storage.from(BUCKET).remove(paths);
  if (rm.error) throw rm.error;
  // The database forgets only the paths whose file is really gone
  const ok = await supabase.rpc('confirm_document_file_removals', { p_paths: paths });
  if (ok.error) throw ok.error;
}

/** A link to the file for a minute (the bucket is private); with `downloadAs`, the browser saves it. */
export async function documentUrl(path: string, downloadAs?: string): Promise<string> {
  if (MOCK) {
    const url = mockFiles.get(path);
    if (!url) throw new Error('Fichier introuvable.');
    return url;
  }
  const { data, error } = await supabase.storage.from(BUCKET)
    .createSignedUrl(path, 60, downloadAs ? { download: downloadAs } : undefined);
  if (error || !data) throw error ?? new Error('Lien indisponible.');
  return data.signedUrl;
}

/** Live changes of the organisation's documents (the reading finishes in the background). Returns the unsubscribe. */
export function subscribeDocuments(
  orgId: string,
  on: (change: { type: 'upsert'; doc: VaultDocument } | { type: 'delete'; id: string }) => void,
): () => void {
  if (MOCK) return () => {};
  const ch = supabase
    .channel(`documents:${orgId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'documents', filter: `org_id=eq.${orgId}` }, ({ eventType, new: n, old: o }) => {
      const row = n as Record<string, unknown>;
      if (eventType === 'DELETE') on({ type: 'delete', id: String((o as Record<string, unknown>).id) });
      // put in the trash: gone from the list
      else if (row.deleted_at) on({ type: 'delete', id: String(row.id) });
      else on({ type: 'upsert', doc: dbToDocument(row) });
    })
    .subscribe();
  return () => { supabase.removeChannel(ch); };
}
