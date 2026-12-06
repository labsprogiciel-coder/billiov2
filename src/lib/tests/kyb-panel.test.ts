import { describe, expect, it } from 'vitest';
import type { ClientDocument, KybFieldMetas, KybValues } from '@/lib/kyb';
import {
  KYB_GROUPS_STORAGE_KEY, kybDraftValue, kybGroupDefaultOpen, kybGroupOpen, kybMismatches, kybMissingLine, kybPanel, kybShownValue,
  loadKybGroupChoices, readingUnderWay, saveKybGroupChoices,
} from '@/lib/kyb-panel';

const today = '2026-12-06';

function kybDoc(docType: string, values: KybValues, over: Partial<ClientDocument> = {}): ClientDocument {
  const fields: KybFieldMetas = {};
  for (const k of Object.keys(values) as (keyof KybValues)[]) fields[k] = { source: 'ocr', confidence: 0.95, p_null: 0.01 };
  return {
    id: `id-${docType}`, clientCode: 'C1', docType, filePath: `org/C1/${docType}.pdf`, fileName: `${docType}.pdf`,
    status: 'verified', readStatus: 'read', readValues: values, readFields: fields, ...over,
  };
}

const RCCM = kybDoc('rccm', { denomination: 'KOSSI BTP', forme_juridique: 'SARL', rccm_number: 'BF-OUA-2019-B-1234', registered_on: '2019-03-12', siege: 'Ouaga 2000' });
const STATUTS = kybDoc('statuts', { capital: 1000000, gerant: 'KOSSI Ibrahim' });
const IFU = kybDoc('ifu', { ifu_number: '00012345B', regime: 'RSI', division_fiscale: 'DME Ouaga I' });
const ASF = kybDoc('asf', { issued_on: '2026-11-02', valid_until: '2027-02-01' }, { issuedOn: '2026-11-02', expiresOn: '2027-02-01' });
const RIB = kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '0421' });

const group = (docs: ClientDocument[], key: string, record = {}) => kybPanel('PM', docs, record, today).groups.find(g => g.key === key);

describe('kybPanel groups', () => {
  it('groups the values read by theme, in the order of the mockup', () => {
    const p = kybPanel('PM', [RCCM, STATUTS, IFU, ASF, RIB], {}, today);
    expect(p.groups.map(g => g.key)).toEqual(['entreprise', 'fiscal', 'banque']);
    const e = p.groups[0]!;
    expect(e.title).toBe('Entreprise');
    expect(e.rows.map(r => [r.label, r.value])).toEqual([
      ['Dénomination', 'KOSSI BTP'], ['Forme juridique', 'SARL'], ['N° RCCM', 'BF-OUA-2019-B-1234'],
      ['Immatriculée le', '12/03/2019'], ['Siège', 'Ouaga 2000'], ['Capital', '1 000 000 F CFA'], ['Gérant', 'KOSSI Ibrahim'],
    ]);
    expect(e.summary).toBe('KOSSI BTP · SARL · RCCM BF-OUA-2019-B-1234');
    expect(e.sourceText).toBe('Extrait RCCM, Statuts · vérifiés');
  });

  it('shows only the rows with a value, and no group without any piece', () => {
    const p = kybPanel('PM', [kybDoc('rccm', { denomination: 'KOSSI BTP', siege: null })], {}, today);
    expect(p.groups.map(g => g.key)).toEqual(['entreprise']);
    expect(p.groups[0]!.rows.map(r => r.label)).toEqual(['Dénomination']);
  });

  it('only shows the groups of the client type (a person: « Identité » from the CNIB)', () => {
    const cnib = kybDoc('cnib', { full_name: 'OUEDRAOGO Awa', id_number: 'B1234567', expires_on: '2031-05-31' });
    const p = kybPanel('PP', [cnib, RCCM], {}, today);
    expect(p.groups.map(g => [g.key, g.title])).toEqual([['gerant', 'Identité']]);
    expect(p.groups[0]!.rows.map(r => r.label)).toEqual(['Nom', 'N° de pièce', 'Expire le']);
    expect(p.groups[0]!.summary).toBe('OUEDRAOGO Awa · Pièce valide');
  });

  it('names the manager group « Gérant » for a company', () => {
    const g = group([kybDoc('cnib-gerant', { full_name: 'KOSSI Ibrahim', id_number: 'B7654321', expires_on: '2030-09-30' })], 'gerant')!;
    expect(g.title).toBe('Gérant');
    expect(g.rows[1]!.label).toBe('N° CNIB');
    expect(g.summary).toBe('KOSSI Ibrahim · CNIB valide');
  });

  it('gives the tax situation from the ASF validity', () => {
    const g = group([IFU, ASF], 'fiscal')!;
    expect(g.rows.map(r => [r.label, r.value, r.tone])).toEqual([
      ['N° IFU', '00012345B', 'plain'], ['Régime', 'RSI', 'plain'], ['Division fiscale', 'DME Ouaga I', 'plain'],
      ['Situation fiscale', 'À jour · jusqu’au 01/02/2027', 'ok'],
    ]);
    const expired = group([kybDoc('asf', {}, { issuedOn: '2026-01-01' })], 'fiscal')!;
    expect(expired.rows[0]).toMatchObject({ label: 'Situation fiscale', value: 'Expirée le 01/04/2026', tone: 'late' });
    expect(expired.sourceText).toBe('ASF · expirée');
    expect(expired.attention).toBe(true);
  });

  it('flags a value read with a low confidence as to check, with the document to correct', () => {
    const ifu = kybDoc('ifu', { ifu_number: '00012345B', regime: 'RSI' }, { status: 'pending', readStatus: 'to_check' });
    ifu.readFields.ifu_number = { source: 'ocr', confidence: 0.4, p_null: 0.01 };
    const g = group([ifu], 'fiscal')!;
    expect(g.rows[0]).toMatchObject({ label: 'N° IFU', tone: 'check', field: { key: 'ifu_number', label: 'N° IFU' } });
    expect(g.rows[0]!.field!.doc).toBe(ifu);
    expect(g.rows[1]!.tone).toBe('plain');
    expect(g.attention).toBe(true);
    expect(g.sourceText).toBe('Attestation IFU · à vérifier');
  });

  it('describes the state of the reading in the source line', () => {
    const justNow = new Date().toISOString();
    expect(group([kybDoc('rccm', {}, { readStatus: 'reading', uploadedAt: justNow })], 'entreprise')!.sourceText).toBe('Extrait RCCM · lecture en cours…');
    expect(group([kybDoc('rccm', {}, { readStatus: 'unreadable' })], 'entreprise')!.sourceText).toBe('Extrait RCCM · lecture impossible');
    const failed = group([kybDoc('rccm', {}, { readStatus: 'failed' }), STATUTS], 'entreprise')!;
    expect(failed.sourceText).toBe('Extrait RCCM lecture échouée · Statuts vérifiés');
    expect(failed.source.map(p => p.rereadable)).toEqual([true, false]);
    // Not read yet: no values shown, the summary falls back on the source line
    expect(group([kybDoc('rccm', { denomination: 'X' }, { readStatus: 'reading', uploadedAt: justNow })], 'entreprise')!.rows).toEqual([]);
  });

  it('does not wait forever for a reading that never started or stopped, and lets it be started again', () => {
    // Uploaded before the reading existed (the migration leaves them « pending »), or a reading that never started
    const old = group([kybDoc('rccm', {}, { readStatus: 'pending', uploadedAt: '2025-03-01T10:00:00Z' })], 'entreprise')!;
    expect(old.sourceText).toBe('Extrait RCCM · pas encore lu');
    expect(old.source[0]!.rereadable).toBe(true);
    expect(group([kybDoc('statuts', {}, { readStatus: 'pending' })], 'entreprise')!.sourceText).toBe('Statuts · pas encore lus');
    // A worker that died mid-reading
    const stuck = group([kybDoc('rccm', {}, { readStatus: 'reading', uploadedAt: '2026-12-01T10:00:00Z', readAt: '2026-12-01T10:00:05Z' })], 'entreprise')!;
    expect(stuck.sourceText).toBe('Extrait RCCM · lecture interrompue');
    expect(stuck.source[0]!.rereadable).toBe(true);
    expect(group([kybDoc('rccm', {}, { readStatus: 'unreadable' })], 'entreprise')!.source[0]!.rereadable).toBe(true);
    // The hook's own view wins (a reading this page started a moment ago)
    const live = kybPanel('PM', [kybDoc('rccm', {}, { readStatus: 'pending', uploadedAt: '2025-03-01T10:00:00Z' })], {}, today, () => true);
    expect(live.groups[0]!.sourceText).toBe('Extrait RCCM · lecture en cours…');
    expect(live.groups[0]!.source[0]!.rereadable).toBe(false);
  });

  it('times a reading from the latest of the upload, its start and this page’s own start', () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    const d = { readStatus: 'reading' as const, uploadedAt: '2026-12-06T11:00:00Z' };
    expect(readingUnderWay(d, now)).toBe(false);
    expect(readingUnderWay({ ...d, readAt: '2026-12-06T11:59:00Z' }, now)).toBe(true);
    // A server clock behind the browser's: the page's own start keeps the wait going
    expect(readingUnderWay(d, now, now - 10_000)).toBe(true);
    expect(readingUnderWay({ readStatus: 'read', uploadedAt: '2026-12-06T11:59:00Z' }, now)).toBe(false);
    expect(readingUnderWay({ readStatus: 'pending' }, now)).toBe(false);
  });

  it('does not call a tax situation nobody checked « à jour »', () => {
    const fresh = group([kybDoc('asf', {}, { status: 'pending' }), kybDoc('cnss', {}, { status: 'pending' })], 'fiscal')!;
    expect(fresh.rows.map(r => [r.label, r.value, r.tone])).toEqual([['Situation fiscale', 'Date inconnue', 'warn'], ['CNSS', 'Date inconnue', 'warn']]);
    expect(fresh.summary).toBe('ASF à vérifier · CNSS à vérifier');
    const dated = group([kybDoc('asf', {}, { status: 'pending', expiresOn: '2027-02-01' })], 'fiscal')!;
    expect(dated.rows[0]).toMatchObject({ value: 'Jusqu’au 01/02/2027', tone: 'plain' });
    expect(dated.summary).toBe('ASF à vérifier');
  });

  it('shows each date read with a doubt as read, apart from the piece’s validity', () => {
    // The ASF's expiry read with a doubt: the database did not copy it to the piece, which has no date
    const asf = kybDoc('asf', { issued_on: '2026-11-02', valid_until: '2027-02-01' }, { status: 'pending', readStatus: 'to_check' });
    asf.readFields.valid_until = { source: 'ocr', confidence: 0.4, p_null: 0.01 };
    const g = group([asf], 'fiscal')!;
    expect(g.rows.map(r => [r.label, r.value, r.tone])).toEqual([
      ['Situation fiscale', 'Date inconnue', 'warn'], ['Valable jusqu’au (ASF)', '01/02/2027', 'check'],
    ]);
    expect(g.rows[0]!.field).toBeUndefined();
    expect(g.rows[1]!.field).toMatchObject({ key: 'valid_until', label: 'Valable jusqu’au (ASF)' });
    expect(g.rows[1]!.field!.doc).toBe(asf);
    expect(g.attention).toBe(true);
  });

  it('says whether the person’s piece is valid from the same date as its source line', () => {
    // An expiry misread (not trusted), the piece's own date entered by hand
    const cnib = kybDoc('cnib-gerant', { full_name: 'KOSSI Ibrahim', expires_on: '2020-09-30' }, { expiresOn: '2030-09-30' });
    cnib.readFields.expires_on = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    const g = group([cnib], 'gerant')!;
    expect(g.summary).toBe('KOSSI Ibrahim · CNIB valide');
    expect(g.sourceText).toBe('CNIB du gérant · vérifiée, valable jusqu’au 30/09/2030');
    // No date on the piece: the date read says it
    expect(group([kybDoc('cnib-gerant', { full_name: 'K', expires_on: '2020-09-30' })], 'gerant')!.summary).toBe('K · CNIB expirée');
  });

  it('does not offer to read again a file too large to be read', () => {
    const big = group([kybDoc('rccm', {}, { readStatus: 'failed', readError: 'too_large_to_read' })], 'entreprise')!;
    expect(big.sourceText).toBe('Extrait RCCM · trop lourd pour la lecture automatique (4 Mo max)');
    expect(big.source[0]!.rereadable).toBe(false);
    expect(group([kybDoc('rccm', {}, { readStatus: 'failed', readError: 'unexpected error' })], 'entreprise')!.source[0]!.rereadable).toBe(true);
  });

  it('agrees the state with the pieces', () => {
    expect(group([RIB], 'banque')!.sourceText).toBe('RIB · vérifié');
    expect(group([kybDoc('rib', {}, { status: 'rejected' })], 'banque')!.sourceText).toBe('RIB · refusé');
    expect(group([kybDoc('cnib-gerant', {}, { status: 'rejected' })], 'gerant')!.sourceText).toBe('CNIB du gérant · refusée');
  });
});

describe('the bank account', () => {
  it('never shows more than the last 4 digits', () => {
    expect(group([RIB], 'banque')!.rows.map(r => r.value)).toEqual(['Coris Bank', '•••• 0421']);
    expect(group([RIB], 'banque')!.summary).toBe('Coris Bank · •••• 0421');
    const leaked = kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '012345678901' });
    expect(group([leaked], 'banque')!.rows[1]!.value).toBe('•••• 8901');
    expect(kybShownValue('account_last4', 'BF42 0123 4567')).toBe('•••• 4567');
    expect(kybShownValue('account_last4', null)).toBe('');
  });
});

describe('a piece whose reading is not done', () => {
  it('shows the values a user set, never those read, on an unreadable piece', () => {
    const rib = kybDoc('rib', { bank_name: 'Ecobank', account_last4: '0421' }, { readStatus: 'unreadable', status: 'pending' });
    rib.readFields.bank_name = { source: 'user', confidence: null, p_null: null, by_name: 'Awa', at: '2026-12-06T10:00:00Z' };
    const g = group([rib], 'banque')!;
    expect(g.rows.map(r => [r.label, r.value, r.tone])).toEqual([['Banque', 'Ecobank', 'plain']]);
    expect(g.sourceText).toBe('RIB · lecture impossible');
  });

  it('keeps showing a value a user set while the piece is read again', () => {
    const ifu = kybDoc('ifu', { ifu_number: '00012345B', regime: 'RSI' }, { readStatus: 'reading', readAt: new Date().toISOString() });
    ifu.readFields.ifu_number = { source: 'user', confidence: null, p_null: null, by_name: 'Awa', at: '2026-12-06T10:00:00Z' };
    expect(group([ifu], 'fiscal')!.rows.map(r => r.value)).toEqual(['00012345B']);
    expect(kybMismatches({ ifu: '00012346Y' }, [ifu])).toHaveLength(1);
  });
});

describe('differences with the client record', () => {
  it('appears only when the IFU or the RCCM read differs, once normalised', () => {
    expect(kybMismatches({ ifu: '00012345 b', rccm: 'bf oua 2019 b 1234' }, [IFU, RCCM])).toEqual([]);
    expect(kybMismatches({ ifu: '—', rccm: '' }, [IFU, RCCM])).toEqual([]);
    expect(kybMismatches({ ifu: '00012346Y' }, [IFU, RCCM])).toEqual([{ key: 'ifu', label: 'IFU sur la fiche', record: '00012346Y', read: '00012345B' }]);
    expect(kybPanel('PM', [IFU], { ifu: '00012345B' }, today).groups.some(g => g.key === 'ecart')).toBe(false);
    const g = group([IFU, RCCM], 'ecart', { ifu: '00012346Y', rccm: 'BF-BBD-2020-A-1' })!;
    expect(g.title).toBe('Écart avec la fiche');
    expect(g.rows.map(r => [r.label, r.value, r.tone])).toEqual([['IFU sur la fiche', '00012346Y', 'warn'], ['RCCM sur la fiche', 'BF-BBD-2020-A-1', 'warn']]);
    expect(g.sourceText).toBe('La fiche client indique un autre IFU et un autre RCCM.');
  });

  it('does not see a difference in the usual ways of writing them on the record', () => {
    const rccm = (v: string) => kybMismatches({ rccm: v }, [RCCM]);
    expect(rccm('BFOUA2019B1234')).toEqual([]);
    expect(rccm('BF OUA 2019 B 01234')).toEqual([]);
    expect(rccm('RC BF-OUA-2019-B-1234')).toEqual([]);
    expect(rccm('RCCM N° BF/OUA/2019/B/1234')).toEqual([]);
    expect(rccm('BF-OUA-2019-B-1235')).toHaveLength(1);
    const ifu = (v: string) => kybMismatches({ ifu: v }, [IFU]);
    expect(ifu('N° IFU : 00012345B')).toEqual([]);
    expect(ifu('IFU 0001 2345 b')).toEqual([]);
    expect(ifu('N° IFU : 00012346B')).toHaveLength(1);
  });

  it('ignores a reading not finished', () => {
    expect(kybMismatches({ ifu: '1' }, [kybDoc('ifu', { ifu_number: '00012345B' }, { readStatus: 'reading' })])).toEqual([]);
  });
});

describe('open by default', () => {
  it('opens a group with something to check, and the differences', () => {
    const p = kybPanel('PM', [RCCM, kybDoc('ifu', { ifu_number: '1' }, { status: 'pending' })], { ifu: '2' }, today);
    expect(p.groups.map(g => [g.key, kybGroupDefaultOpen(g)])).toEqual([['entreprise', false], ['fiscal', true], ['ecart', true]]);
  });

  it('lets the remembered choice win', () => {
    const g = { key: 'fiscal' as const, attention: true };
    expect(kybGroupOpen(g, {})).toBe(true);
    expect(kybGroupOpen(g, { fiscal: false })).toBe(false);
    expect(kybGroupOpen({ key: 'banque', attention: false }, { banque: true })).toBe(true);
  });

  it('remembers the choices per group, and survives a broken or blocked storage', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    saveKybGroupChoices(storage, { banque: true, fiscal: false });
    expect(loadKybGroupChoices(storage)).toEqual({ banque: true, fiscal: false });
    store.set(KYB_GROUPS_STORAGE_KEY, '{not json');
    expect(loadKybGroupChoices(storage)).toEqual({});
    store.set(KYB_GROUPS_STORAGE_KEY, '{"banque":"yes","other":true}');
    expect(loadKybGroupChoices(storage)).toEqual({});
    const blocked = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(loadKybGroupChoices(blocked)).toEqual({});
    expect(() => saveKybGroupChoices(blocked, { banque: true })).not.toThrow();
    expect(loadKybGroupChoices(undefined)).toEqual({});
  });
});

describe('kybMissingLine', () => {
  it('lists the pieces missing, refused or expired, and those expiring soon apart', () => {
    const items = kybPanel('PM', [RCCM, kybDoc('rib', {}, { status: 'rejected' }), kybDoc('asf', {}, { expiresOn: '2026-12-20' })], {}, today).items;
    expect(kybMissingLine(items)).toEqual({
      missing: ['Attestation IFU', 'Statuts de la société', 'Attestation CNSS', 'CNIB du gérant', 'Relevé d’identité bancaire (RIB) (à renvoyer)'],
      expiring: ['Attestation de situation fiscale'],
    });
  });
});

describe('kybDraftValue', () => {
  it('takes a capital as typed or grouped by thousands, never a decimal', () => {
    expect(kybDraftValue('capital', '1000000')).toBe(1000000);
    expect(kybDraftValue('capital', '1 000 000')).toBe(1000000);
    expect(kybDraftValue('capital', '1\u202f000\u202f000')).toBe(1000000);
    expect(kybDraftValue('capital', '1.000.000')).toBe(1000000);
    // sent as typed: the database refuses it, its magnitude is never changed
    expect(kybDraftValue('capital', '100.50')).toBe('100.50');
    expect(kybDraftValue('capital', '1.000,50')).toBe('1.000,50');
    expect(kybDraftValue('capital', '10 00')).toBe('10 00');
    expect(kybDraftValue('capital', '  ')).toBeNull();
  });

  it('takes an account as exactly 4 digits, never a longer number', () => {
    expect(kybDraftValue('account_last4', ' 8901 ')).toBe('8901');
    expect(kybDraftValue('account_last4', '012345678901')).toBeUndefined();
    expect(kybDraftValue('account_last4', '890')).toBeUndefined();
    expect(kybDraftValue('account_last4', '')).toBeNull();
    expect(kybDraftValue('siege', ' Ouaga ')).toBe('Ouaga');
  });

  it('never takes a bank name that carries an account number, nor any digit', () => {
    expect(kybDraftValue('bank_name', ' Coris Bank ')).toBe('Coris Bank');
    expect(kybDraftValue('bank_name', 'Banque 2')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Coris Bank 01')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'BOA 12 Burkina')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Coris Bank 0123 4567 8901')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Coris Bank 0123')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Coris Bank 01 23')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Coris 1.2-3')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Coris Bank 01/23')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Coris Bank 01\u00a023')).toBeUndefined();
    expect(kybDraftValue('bank_name', 'Banque 2000')).toBeUndefined();
    expect(kybDraftValue('bank_name', '')).toBeNull();
  });
});
