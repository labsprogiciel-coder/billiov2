import { describe, expect, it } from 'vitest';
import { kybItems, type ClientDocument, type KybFieldMetas, type KybValues } from '@/lib/kyb';
import {
  kybDraftValue, kybMissingLine, kybPieceSays, kybReadingLine, kybReadingNote, kybShownValue, kybValidity, readingUnderWay, sameIfu, sameRccm,
} from '@/lib/kyb-panel';

// The KYB pieces and their values: how a piece's reading and validity read, how values show and compare.

const today = '2026-12-06';

function kybDoc(docType: string, values: KybValues, over: Partial<ClientDocument> = {}): ClientDocument {
  const fields: KybFieldMetas = {};
  for (const k of Object.keys(values) as (keyof KybValues)[]) fields[k] = { source: 'ocr', confidence: 0.95, p_null: 0.01 };
  return {
    id: `id-${docType}`, clientCode: 'C1', docType, filePath: `org/C1/${docType}.pdf`, fileName: `${docType}.pdf`,
    status: 'verified', readStatus: 'read', readValues: values, readFields: fields, ...over,
  };
}

const item = (d: ClientDocument) => kybItems('PM', [d], today).find(i => i.doc.key === d.docType)!;
const note = (d: ClientDocument, live?: (d: ClientDocument) => boolean) => kybReadingNote(item(d), live);

describe('the reading of a piece', () => {
  it('sums up the readings not done, for the status line', () => {
    const justNow = new Date().toISOString();
    const items = kybItems('PM', [
      kybDoc('rccm', {}, { readStatus: 'failed' }),
      kybDoc('ifu', {}, { readStatus: 'reading', uploadedAt: justNow }),
      kybDoc('statuts', {}, { readStatus: 'failed', readError: 'too_large_to_read' }),
      kybDoc('rib', { bank_name: 'Coris Bank' }),
    ], today);
    expect(kybReadingLine(items)).toEqual([
      '1 lecture en cours', 'Lecture à relancer : Extrait RCCM', 'Trop lourd pour la lecture : Statuts de la société',
    ]);
    expect(kybReadingLine(kybItems('PM', [kybDoc('rib', { bank_name: 'Coris Bank' })], today))).toEqual([]);
  });

  it('says where a reading stands while it is not done, and nothing once it is', () => {
    const justNow = new Date().toISOString();
    expect(note(kybDoc('rccm', {}, { readStatus: 'reading', uploadedAt: justNow }))).toEqual({ text: 'lecture en cours…', rereadable: false });
    expect(note(kybDoc('rccm', {}, { readStatus: 'unreadable' }))).toEqual({ text: 'lecture impossible', rereadable: true });
    expect(note(kybDoc('rccm', {}, { readStatus: 'failed' }))).toEqual({ text: 'lecture échouée', rereadable: true });
    expect(note(kybDoc('rccm', { denomination: 'X' }))).toBeNull();
    expect(note(kybDoc('rccm', { denomination: 'X' }, { readStatus: 'to_check' }))).toBeNull();
  });

  it('does not wait forever for a reading that never started or stopped, and lets it be started again', () => {
    // Uploaded before the reading existed (the migration leaves them « pending »), or a reading that never started
    expect(note(kybDoc('rccm', {}, { readStatus: 'pending', uploadedAt: '2025-03-01T10:00:00Z' }))).toEqual({ text: 'pas encore lu', rereadable: true });
    expect(note(kybDoc('statuts', {}, { readStatus: 'pending' }))!.text).toBe('pas encore lus');
    expect(note(kybDoc('rib', {}, { readStatus: 'pending' }))!.text).toBe('pas encore lu');
    expect(note(kybDoc('cnib-gerant', {}, { readStatus: 'pending' }))!.text).toBe('pas encore lue');
    // A worker that died mid-reading
    expect(note(kybDoc('rccm', {}, { readStatus: 'reading', uploadedAt: '2026-12-01T10:00:00Z', readAt: '2026-12-01T10:00:05Z' })))
      .toEqual({ text: 'lecture interrompue', rereadable: true });
    // The hook's own view wins (a reading this page started a moment ago)
    expect(note(kybDoc('rccm', {}, { readStatus: 'pending', uploadedAt: '2025-03-01T10:00:00Z' }), () => true))
      .toEqual({ text: 'lecture en cours…', rereadable: false });
  });

  it('does not offer to read again a file too large to be read', () => {
    expect(note(kybDoc('rccm', {}, { readStatus: 'failed', readError: 'too_large_to_read' })))
      .toEqual({ text: 'trop lourd pour la lecture automatique (4 Mo max)', rereadable: false });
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
});

describe('the validity of a piece', () => {
  it('does not call a tax situation nobody checked « à jour »', () => {
    expect(kybValidity(item(kybDoc('asf', {}, { status: 'pending', expiresOn: '2027-02-01' })))).toEqual({ value: 'Jusqu’au 01/02/2027', tone: 'plain' });
    expect(kybValidity(item(kybDoc('asf', {}, { status: 'pending' })))).toEqual({ value: 'Date inconnue', tone: 'warn' });
    expect(kybValidity(item(kybDoc('asf', {}, { expiresOn: '2027-02-01' })))).toEqual({ value: 'À jour · jusqu’au 01/02/2027', tone: 'ok' });
    expect(kybValidity(item(kybDoc('asf', {}, { expiresOn: '2026-12-20' })))).toEqual({ value: 'Expire le 20/12/2026', tone: 'warn' });
    expect(kybValidity(item(kybDoc('asf', {}, { expiresOn: '2026-11-20' })))).toEqual({ value: 'Expirée le 20/11/2026', tone: 'late' });
    expect(kybValidity(item(kybDoc('asf', {}, { status: 'rejected' })))).toEqual({ value: 'Pièce refusée', tone: 'late' });
  });
});

describe('values', () => {
  it('never shows more than the last 4 digits of an account', () => {
    expect(kybShownValue('account_last4', '0421')).toBe('•••• 0421');
    expect(kybShownValue('account_last4', '012345678901')).toBe('•••• 8901');
    expect(kybShownValue('account_last4', 'BF42 0123 4567')).toBe('•••• 4567');
    expect(kybShownValue('account_last4', null)).toBe('');
  });

  it('compares an IFU or an RCCM in the usual ways of writing them', () => {
    expect(sameIfu('00012345 B', '00012345B')).toBe(true);
    expect(sameIfu('IFU : 00012345B', '00012345B')).toBe(true);
    expect(sameIfu('00012345A', '00012345B')).toBe(false);
    expect(sameRccm('BFOUA2019B1234', 'BF-OUA-2019-B-1234')).toBe(true);
    expect(sameRccm('RC BF OUA 2019 B 01234', 'BF-OUA-2019-B-1234')).toBe(true);
    expect(sameRccm('BF-OUA-2015-B-1201', 'BF-OUA-2019-B-1234')).toBe(false);
  });

  it('never takes two different numbers for the same one', () => {
    // The category's digits and the number run together the same, but they are other companies
    expect(sameRccm('BF-OUA-01-2019-B1-21234', 'BF-OUA-01-2019-B12-1234')).toBe(false);
    expect(sameRccm('BF OUA 01 2019 B1 21234', 'BF-OUA-01-2019-B12-1234')).toBe(false);
    // Written in parts the same, the number's leading zeros aside
    expect(sameRccm('BF-OUA-01-2019-B12-01234', 'bf oua 01 2019 b12 1234')).toBe(true);
    // A digit more is another IFU; a prefix of letters is not
    expect(sameIfu('900012345B', '00012345B')).toBe(false);
    expect(sameIfu('BF00012345B', '00012345B')).toBe(true);
  });

  it('names what a piece says', () => {
    expect(kybPieceSays('rccm')).toBe('L’extrait RCCM indique');
    expect(kybPieceSays('statuts')).toBe('Les statuts indiquent');
    expect(kybPieceSays('ifu')).toBe('L’attestation IFU indique');
  });
});

describe('kybMissingLine', () => {
  it('lists the pieces missing, refused or expired, and those expiring soon apart', () => {
    const items = kybItems('PM', [kybDoc('rccm', {}), kybDoc('rib', {}, { status: 'rejected' }), kybDoc('asf', {}, { expiresOn: '2026-12-20' })], today);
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
