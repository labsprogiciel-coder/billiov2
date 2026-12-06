import { describe, expect, it } from 'vitest';
import {
  CONFIDENCE_MIN, applyPatch, correctionPatch, documentRefusal, crossChecks, docLinks, fieldState, fieldsToCheck, isUnlinked,
  kybToVault, linkLabel, matchDocument, normaliseIfu, normaliseName, parseAmount, parseFieldInput,
  canReread, clientDocState, clientDocVia, clientVaultDocuments, insertLinks, isStaleReading, linkAfterReading, readStateLabel, readStateTone, recomputeFromTtc, safeFileName, titleFromFileName, vatRateOf, vaultFileError,
  type FieldMeta, type MatchContext, type VaultDocument,
} from '@/lib/vault';

const TODAY = '2026-12-05';
const ocr = (confidence: number): FieldMeta => ({ source: 'ocr', confidence, p_null: 0.01 });
const user: FieldMeta = { source: 'user', confidence: null, p_null: null, by: 'u1', by_name: 'Awa Ouédraogo', at: '2026-12-05T10:00:00Z' };

function doc(over: Partial<VaultDocument> = {}): VaultDocument {
  return {
    id: 'd1', kind: 'facture_fournisseur', title: 'Facture', fileName: 'f.pdf', filePath: 'org/x-f.pdf',
    mimeType: 'application/pdf', sizeBytes: 1000, fields: {}, readStatus: 'read', links: {},
    uploadedAt: '2026-12-01T09:00:00Z', source: 'vault', ...over,
  };
}

const invoiceRead = (over: Partial<VaultDocument> = {}) => doc({
  docDate: '2026-11-03', docNumber: 'FA-0012', supplierName: 'BurkinaFarm SARL', supplierIfu: '00045678D',
  amountHt: 100000, amountTva: 18000, amountTtc: 118000,
  fields: {
    kind: ocr(0.97), doc_date: ocr(0.95), doc_number: ocr(0.9), supplier_name: ocr(0.9), supplier_ifu: ocr(0.9),
    amount_ht: ocr(0.95), amount_tva: ocr(0.95), amount_ttc: ocr(0.95),
  },
  ...over,
});

describe('files', () => {
  it('takes PDFs and photos up to 10 Mo', () => {
    expect(vaultFileError({ type: 'application/pdf', size: 1000 })).toBeNull();
    expect(vaultFileError({ type: 'image/webp', size: 10 * 1024 * 1024 })).toBeNull();
    expect(vaultFileError({ type: 'image/gif', size: 1000 })).toBe('Formats acceptés : PDF, JPG, PNG ou WebP.');
    expect(vaultFileError({ type: 'image/png', size: 10 * 1024 * 1024 + 1 })).toBe('Le fichier dépasse 10 Mo.');
    expect(vaultFileError({ type: 'image/png', size: 0 })).toBe('Le fichier est vide.');
  });

  it('makes a safe storage name and a title', () => {
    expect(safeFileName('Reçu été 2026 (1).PDF')).toBe('Recu-ete-2026-1-.PDF');
    expect(safeFileName('../../etc')).toBe('etc');
    expect(safeFileName('')).toBe('document');
    expect(titleFromFileName('Facture SONABEL.pdf')).toBe('Facture SONABEL');
  });
});

describe('re-exported reading rules', () => {
  it('threshold, IFU and cross-checks come from worker/vault-rules.ts', () => {
    expect(CONFIDENCE_MIN).toBe(0.8);
    expect(normaliseIfu('IFU : 0004 5678-d')).toBe('00045678D');
    expect(crossChecks({ amount_ht: 100000, amount_tva: 18000, amount_ttc: 120000 }, TODAY))
      .toEqual(['amount_ht', 'amount_tva', 'amount_ttc']);
  });
});

describe('fieldState', () => {
  it('tells read, to check, corrected and empty values apart', () => {
    const d = invoiceRead({ fields: { ...invoiceRead().fields, amount_ttc: ocr(0.6), supplier_name: user } });
    expect(fieldState(d, 'amount_ht', TODAY)).toBe('ocr');
    expect(fieldState(d, 'amount_ttc', TODAY)).toBe('ocr-check');
    expect(fieldState(d, 'supplier_name', TODAY)).toBe('user');
    expect(fieldState(doc(), 'amount_ttc', TODAY)).toBe('empty');
    // the default kind of an unread document is not a reading
    expect(fieldState(doc({ kind: 'autre' }), 'kind', TODAY)).toBe('empty');
  });

  it('flags a value failing a cross-check even when read confidently', () => {
    const d = invoiceRead({ amountTtc: 130000 });
    expect(fieldsToCheck(d, TODAY)).toEqual(['amount_ht', 'amount_tva', 'amount_ttc']);
  });

  it('never flags KYB rows', () => {
    expect(fieldsToCheck(kybToVault({ id: 'k', clientCode: 'CLI-1', docType: 'ifu', filePath: 'p/a.pdf', fileName: 'a.pdf', status: 'pending', readStatus: 'pending', readValues: {}, readFields: {} }, 'Attestation IFU'), TODAY)).toEqual([]);
  });
});

describe('readStateLabel', () => {
  it('says what the reading gave', () => {
    expect(readStateLabel(doc({ readStatus: 'pending' }), TODAY)).toBe('Non lu');
    expect(readStateLabel(doc({ readStatus: 'reading' }), TODAY)).toBe('Lecture…');
    expect(readStateLabel(invoiceRead({ links: { supplierBillId: 'b1' } }), TODAY)).toBe('✓ Lu');
    expect(readStateLabel(invoiceRead(), TODAY)).toBe('Lu · non rattaché');
    expect(readStateLabel(doc({ readStatus: 'unreadable' }), TODAY)).toBe('Illisible · reprendre la photo');
    expect(readStateLabel(doc({ readStatus: 'failed' }), TODAY)).toBe('Échec de lecture');
    const low = invoiceRead({ readStatus: 'to_check', fields: { ...invoiceRead().fields, amount_ttc: ocr(0.5) } });
    expect(readStateLabel(low, TODAY)).toBe('Montant TTC peu lisible : corrigez-le');
    expect(readStateTone(low, TODAY)).toBe('partial');
    expect(readStateTone(doc({ readStatus: 'failed' }), TODAY)).toBe('late');
  });
});

describe('a reading that never finished', () => {
  const NOW = Date.parse('2026-12-05T10:00:00Z');
  const stuck = doc({ readStatus: 'reading', readAt: '2026-12-05T09:56:00Z' });
  const running = doc({ readStatus: 'reading', readAt: '2026-12-05T09:59:00Z' });
  it('is stale after 3 minutes, never while running or without a date', () => {
    expect(isStaleReading(stuck, NOW)).toBe(true);
    expect(isStaleReading(running, NOW)).toBe(false);
    expect(isStaleReading(doc({ readStatus: 'reading' }), NOW)).toBe(false);
    expect(isStaleReading(doc({ readStatus: 'failed', readAt: '2026-12-01T09:00:00Z' }), NOW)).toBe(false);
  });
  it('may be read again, like a document not read yet; a read one may not', () => {
    expect(canReread(stuck, NOW)).toBe(true);
    expect(canReread(running, NOW)).toBe(false);
    for (const readStatus of ['pending', 'failed', 'unreadable'] as const) expect(canReread(doc({ readStatus }), NOW)).toBe(true);
    for (const readStatus of ['read', 'to_check'] as const) expect(canReread(doc({ readStatus }), NOW)).toBe(false);
    expect(canReread(doc({ readStatus: 'pending', source: 'kyb' }), NOW)).toBe(false);
  });
  it('shows as a failed reading', () => {
    const old = doc({ readStatus: 'reading', readAt: '2026-01-01T00:00:00Z' });
    expect(readStateLabel(old, TODAY)).toBe('Échec de lecture');
    expect(readStateTone(old, TODAY)).toBe('late');
  });
});

describe('amounts', () => {
  it('splits a TTC at 18 % into whole F', () => {
    expect(recomputeFromTtc(118000)).toEqual({ ht: 100000, tva: 18000 });
    const { ht, tva } = recomputeFromTtc(100001);
    expect(ht + tva).toBe(100001);
    expect(recomputeFromTtc(110000, 0.1)).toEqual({ ht: 100000, tva: 10000 });
  });

  it('keeps the rate the document shows', () => {
    expect(vatRateOf({ amountHt: 100000, amountTva: 18000 })).toBe(0.18);
    expect(vatRateOf({ amountHt: 100000, amountTva: 10000 })).toBeCloseTo(0.1);
    expect(vatRateOf({})).toBe(0.18);
  });

  it('parses what people type', () => {
    expect(parseAmount('125 000 F')).toBe(125000);
    expect(parseAmount('125.000')).toBe(125000);
    expect(parseAmount('12,5')).toBe(13);
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('abc')).toEqual({ error: 'Saisissez un montant en F CFA.' });
  });

  it('parses each field', () => {
    expect(parseFieldInput('amount_ttc', '35 000', TODAY)).toEqual({ value: 35000 });
    expect(parseFieldInput('doc_date', '2026-12-06', TODAY)).toEqual({ error: 'La date ne peut pas être dans le futur.' });
    expect(parseFieldInput('doc_date', '', TODAY)).toEqual({ value: null });
    expect(parseFieldInput('supplier_ifu', '0004 5678 d', TODAY)).toEqual({ value: '00045678D' });
    expect(parseFieldInput('kind', 'recu', TODAY)).toEqual({ value: 'recu' });
    expect(parseFieldInput('kind', 'n’importe', TODAY)).toEqual({ error: 'Choisissez un type de document.' });
    expect(parseFieldInput('supplier_name', '  Sahel   Office ', TODAY)).toEqual({ value: 'Sahel Office' });
  });
});

describe('corrections', () => {
  it('correcting the TTC splits HT and TVA again, and closes the check', () => {
    const d = invoiceRead({ readStatus: 'to_check', amountTtc: 120000, fields: { ...invoiceRead().fields, amount_ttc: ocr(0.5) } });
    expect(correctionPatch(d, 'amount_ttc', 118000, TODAY)).toEqual({
      amount_ttc: 118000, amount_ht: 100000, amount_tva: 18000, read_status: 'read',
    });
  });

  it('stays « à vérifier » while another field is flagged', () => {
    const d = invoiceRead({ readStatus: 'to_check', fields: { ...invoiceRead().fields, doc_number: ocr(0.4), supplier_ifu: ocr(0.3) } });
    expect(correctionPatch(d, 'doc_number', 'FA-0013', TODAY)).toEqual({ doc_number: 'FA-0013' });
  });

  it('applyPatch stamps only the values that change, and the links', () => {
    const d = invoiceRead();
    const next = applyPatch(d, { amount_ttc: 118000, doc_number: 'FA-9', client_code: 'CLI-1' }, user);
    expect(next.fields.amount_ttc).toEqual(ocr(0.95));
    expect(next.fields.doc_number).toBe(user);
    expect(next.docNumber).toBe('FA-9');
    expect(next.links).toEqual({ clientCode: 'CLI-1' });
    expect(d.links).toEqual({});
    expect(applyPatch(d, { client_code: null }, user).links.clientCode).toBeUndefined();
  });
});

describe('KYB rows', () => {
  it('map to read-only attestations of the client', () => {
    const v = kybToVault({
      id: 'k1', clientCode: 'CLI-0001', docType: 'ifu', filePath: 'org/CLI-0001/ifu-x.png', fileName: 'ifu.png',
      issuedOn: '2026-01-10', status: 'verified', uploadedByName: 'Issa', uploadedAt: '2026-01-11T08:00:00Z',
      readStatus: 'read', readValues: { ifu_number: '00012345B' }, readFields: {},
    }, 'Attestation IFU');
    expect(v).toMatchObject({
      id: 'kyb:k1', kind: 'attestation', title: 'Attestation IFU', mimeType: 'image/png', docDate: '2026-01-10',
      links: { clientCode: 'CLI-0001' }, source: 'kyb', uploadedByName: 'Issa',
    });
    expect(readStateLabel(v)).toBe('Dossier client');
    expect(isUnlinked(v)).toBe(false);
  });
});

describe('matchDocument', () => {
  const ctx: MatchContext = {
    invoices: [{ id: 'BR-1', number: 'FACT-2026-0004', client: 'CLI-0002' }, { id: 'INV-0041', client: 'CLI-0001' }],
    clients: [
      { code: 'CLI-0001', name: 'Ets Kaboré & Fils', ifu: '00012345A' },
      { code: 'CLI-0002', name: 'Sahel Banque', ifu: '' },
      { code: 'CLI-0003', name: 'Sahel Banque SA' },
    ],
    supplierBills: [
      { id: 'b1', piece: 'FA-0012', htAmount: 100000, tvaAmount: 18000 },
      { id: 'b2', piece: 'FA 0099', htAmount: 50000, tvaAmount: 9000 },
      { id: 'b3', piece: 'FA-0099', htAmount: 50000, tvaAmount: 9000 },
    ],
  };

  it('links a supplier invoice to its bill by piece and TTC', () => {
    expect(matchDocument(invoiceRead(), ctx)).toEqual({ key: 'supplierBillId', id: 'b1' });
    // TTC disagrees: no bill, and nothing else fits
    expect(matchDocument(invoiceRead({ amountTtc: 200000, supplierIfu: undefined, supplierName: 'X' }), ctx)).toBeNull();
  });

  it('never picks between several candidates', () => {
    expect(matchDocument(invoiceRead({ docNumber: 'FA-0099', amountTtc: 59000, supplierIfu: undefined, supplierName: 'Sahel Banque' }), ctx)).toBeNull();
  });

  it('links to one of our invoices by number, or legacy id', () => {
    expect(matchDocument(invoiceRead({ docNumber: 'fact 2026 0004', amountTtc: undefined }), ctx)).toEqual({ key: 'invoiceId', id: 'BR-1' });
    expect(matchDocument(invoiceRead({ docNumber: 'INV-0041' }), ctx)).toEqual({ key: 'invoiceId', id: 'INV-0041' });
  });

  it('links to a client by IFU, else by name', () => {
    expect(matchDocument(invoiceRead({ docNumber: undefined, supplierIfu: '0001 2345 a' }), ctx)).toEqual({ key: 'clientCode', id: 'CLI-0001' });
    expect(matchDocument(invoiceRead({ docNumber: undefined, supplierIfu: undefined, supplierName: 'KABORE et fils SARL' }), ctx)).toEqual({ key: 'clientCode', id: 'CLI-0001' });
  });

  it('ignores KYB rows', () => {
    expect(matchDocument({ ...invoiceRead(), source: 'kyb' }, ctx)).toBeNull();
  });

  it('normalises names without legal forms or accents', () => {
    expect(normaliseName('SARL Ets. Kaboré & Fils')).toBe('kabore fils');
    // « Sahel Banque » and « Sahel Banque SA » are the same name: two clients, no link
    expect(matchDocument(invoiceRead({ docNumber: undefined, supplierIfu: undefined, supplierName: 'Sahel Banque' }), ctx)).toBeNull();
  });
});

describe('links', () => {
  it('lists and names them', () => {
    const d = doc({ links: { invoiceId: 'BR-1', clientCode: 'CLI-0001', supplierBillId: 'b1' } });
    expect(docLinks(d)).toEqual([
      { key: 'clientCode', id: 'CLI-0001' }, { key: 'invoiceId', id: 'BR-1' }, { key: 'supplierBillId', id: 'b1' },
    ]);
    const labels = {
      clients: { 'CLI-0001': { name: 'Kaboré & Fils' } },
      invoices: [{ id: 'BR-1', number: 'FACT-2026-0004' }],
      supplierBills: [{ id: 'b1', piece: 'FA-0012', supplier: 'BurkinaFarm' }],
    };
    expect(docLinks(d).map(l => linkLabel(l.key, l.id, labels))).toEqual([
      'Kaboré & Fils', 'Facture FACT-2026-0004', 'Facture fournisseur FA-0012 · BurkinaFarm',
    ]);
    expect(isUnlinked(doc())).toBe(true);
  });
});

describe('clientVaultDocuments', () => {
  const kyb = kybToVault({ id: 'k1', clientCode: 'C1', docType: 'rccm', filePath: 'C1/rccm.pdf', fileName: 'rccm.pdf', status: 'verified', issuedOn: '2026-01-10', uploadedAt: '2026-01-11T08:00:00Z', readStatus: 'pending', readValues: {}, readFields: {} }, 'RCCM');
  const docs = [
    doc({ id: 'direct', links: { clientCode: 'C1' }, docDate: '2026-11-03' }),
    doc({ id: 'inv', links: { invoiceId: 'INV-1' }, uploadedAt: '2026-12-02T09:00:00Z' }),
    doc({ id: 'quote', links: { quoteId: 'DEV-1' }, docDate: '2026-10-01' }),
    doc({ id: 'other-client', links: { clientCode: 'C2' }, docDate: '2026-12-04' }),
    doc({ id: 'other-inv', links: { invoiceId: 'INV-9' } }),
    doc({ id: 'unlinked' }),
    kyb,
  ];

  it('keeps the documents of the client, its invoices, its quotes and its KYB files, newest first', () => {
    expect(clientVaultDocuments(docs, 'C1', ['INV-1'], ['DEV-1']).map(d => d.id)).toEqual(['inv', 'direct', 'quote', 'kyb:k1']);
  });

  it('dates a document without a date by the day it was added, and breaks ties by the upload time', () => {
    const a = doc({ id: 'a', links: { clientCode: 'C1' }, uploadedAt: '2026-12-01T08:00:00Z' });
    const b = doc({ id: 'b', links: { clientCode: 'C1' }, docDate: '2026-12-01', uploadedAt: '2026-12-01T10:00:00Z' });
    expect(clientVaultDocuments([a, b], 'C1', [], []).map(d => d.id)).toEqual(['b', 'a']);
  });

  it('gives nothing without a client', () => {
    expect(clientVaultDocuments(docs, '', ['INV-1'], [])).toEqual([]);
  });

  it('says how each document is tied to the client', () => {
    expect(clientDocVia(docs[0]!, 'C1')).toEqual({ key: 'clientCode' });
    expect(clientDocVia(docs[1]!, 'C1')).toEqual({ key: 'invoiceId', id: 'INV-1' });
    expect(clientDocVia(docs[2]!, 'C1')).toEqual({ key: 'quoteId', id: 'DEV-1' });
    expect(clientDocVia(kyb, 'C1')).toEqual({ key: 'kyb' });
    // linked to the client and to one of its invoices: to the client first
    expect(clientDocVia(doc({ links: { clientCode: 'C1', invoiceId: 'INV-1' } }), 'C1')).toEqual({ key: 'clientCode' });
  });
});

describe('clientDocState', () => {
  it('shows « À vérifier » when a value read needs checking', () => {
    const d = invoiceRead({ readStatus: 'to_check', fields: { ...invoiceRead().fields, amount_ttc: ocr(0.4) } });
    expect(clientDocState(d, TODAY)).toEqual({ label: 'À vérifier', tone: 'partial' });
  });

  it('shows the reading state when the document is not read, nothing once read', () => {
    expect(clientDocState(doc({ readStatus: 'reading', readAt: new Date().toISOString() }), TODAY)?.label).toBe('Lecture…');
    expect(clientDocState(doc({ readStatus: 'failed' }), TODAY)?.label).toBe('Échec de lecture');
    expect(clientDocState(doc({ readStatus: 'pending' }), TODAY)?.label).toBe('Non lu');
    expect(clientDocState(invoiceRead(), TODAY)).toBeNull();
  });

  it('shows nothing for a KYB file', () => {
    const k = kybToVault({ id: 'k1', clientCode: 'C1', docType: 'rccm', filePath: 'p', fileName: 'f.pdf', status: 'pending', readStatus: 'pending', readValues: {}, readFields: {} }, 'RCCM');
    expect(clientDocState(k, TODAY)).toBeNull();
  });
});

describe('importing for a record', () => {
  const ctx: MatchContext = {
    invoices: [{ id: 'INV-7', number: 'FA-0012', client: 'C9' }],
    clients: [{ code: 'C9', name: 'BurkinaFarm', ifu: '00045678D' }],
    supplierBills: [],
  };

  it('inserts the document with its link', () => {
    expect(insertLinks({ key: 'clientCode', id: 'C1' })).toEqual({ client_code: 'C1' });
    expect(insertLinks()).toEqual({});
  });

  it('never matches a document imported for a record to another one', () => {
    const read = invoiceRead({ links: { clientCode: 'C1' } });
    expect(linkAfterReading(read, ctx, { key: 'clientCode', id: 'C1' })).toBeNull();
    // even if the link were lost on the way
    expect(linkAfterReading(invoiceRead(), ctx, { key: 'clientCode', id: 'C1' })).toBeNull();
  });

  it('matches a plain import that is still unlinked, and leaves a linked one alone', () => {
    expect(linkAfterReading(invoiceRead(), ctx)).toEqual({ key: 'invoiceId', id: 'INV-7' });
    expect(linkAfterReading(invoiceRead({ links: { clientCode: 'C1' } }), ctx)).toBeNull();
  });
});

describe('documentRefusal', () => {
  it('words the documents table refusals in French', () => {
    expect(documentRefusal({ code: '42501', message: 'document_link_not_visible' })).toMatch(/ne fait pas partie de vos dossiers/);
    expect(documentRefusal({ code: '42501', message: 'document_link_other_org' })).toMatch(/introuvable dans votre entreprise/);
    expect(documentRefusal({ code: '42501', message: 'document_file_not_yours' })).toMatch(/pas été déposé par vous/);
  });

  it('leaves any other error alone', () => {
    expect(documentRefusal({ code: '42501', message: 'new row violates row-level security policy' })).toBeNull();
    expect(documentRefusal(new Error('network'))).toBeNull();
    expect(documentRefusal(null)).toBeNull();
    expect(documentRefusal('document_link_not_visible')).toBeNull();
  });
});
