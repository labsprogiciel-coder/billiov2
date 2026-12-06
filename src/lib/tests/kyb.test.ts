import { describe, expect, it } from 'vitest';
import {
  KYB_DOCS, KYB_FIELDS, KYB_FIELD_LABEL, KYB_READ_STATUS_LABEL, addMonths, documentsToRequest, kybCrossChecks, kybFieldKeys,
  kybItems, kybNeedsCheck, kybReadingStatus, kybRequestMessage, kybStateLabel, kybSummary, kybSummaryLabel, kybValueLabel,
  normaliseFormeJuridique, normaliseKybIfu, normaliseLast4, normaliseRccm, normaliseRegime,
  type ClientDocument,
} from '@/lib/kyb';

const today = '2026-11-14';
const doc = (docType: string, status: ClientDocument['status'], dates: Partial<Pick<ClientDocument, 'issuedOn' | 'expiresOn'>> = {}): ClientDocument =>
  ({ id: docType, clientCode: 'KB', docType, filePath: `o/KB/${docType}.pdf`, fileName: `${docType}.pdf`, status, readStatus: 'pending', readValues: {}, readFields: {}, ...dates });

describe('addMonths', () => {
  it('keeps the day, clamped to the month’s end', () => {
    expect(addMonths('2026-08-14', 3)).toBe('2026-11-14');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
  });
});

describe('kybItems and kybSummary', () => {
  const items = kybItems('PM', [
    doc('rccm', 'verified'),
    doc('ifu', 'verified', { expiresOn: '2026-11-30' }),         // 16 days left
    doc('statuts', 'pending'),
    doc('asf', 'verified', { issuedOn: '2026-07-01' }),           // 3 months: ended 1 October
    doc('cnss', 'verified', { issuedOn: '2026-10-01' }),          // valid until 1 January
    doc('cnib-gerant', 'rejected'),
  ], today);

  it('works out each document’s state', () => {
    expect(Object.fromEntries(items.map(i => [i.doc.key, i.state]))).toEqual({
      rccm: 'verified', ifu: 'expiring', statuts: 'to-check', asf: 'expired', cnss: 'verified', 'cnib-gerant': 'rejected', rib: 'missing',
    });
    expect(kybStateLabel(items[1])).toBe('Expire dans 16 j');
    expect(items[3].validUntil).toBe('2026-10-01');
  });

  it('sums them up', () => {
    const s = kybSummary(items);
    expect(s).toMatchObject({ required: 7, verified: 3, toCheck: 1, expired: 1, missing: 2, complete: false, needsAttention: true });
    expect(kybSummaryLabel(s)).toBe('3 sur 7 vérifiés · 1 à vérifier · 1 expiré · 2 manquants');
  });

  it('is complete when every document is checked and valid', () => {
    const s = kybSummary(kybItems('PP', [doc('cnib', 'verified', { expiresOn: '2030-01-01' })], today));
    expect(s).toMatchObject({ complete: true, needsAttention: false });
    expect(kybSummaryLabel(kybSummary(kybItems('CC', [], today)))).toBe('Aucun document demandé');
  });

  it('asks for what is missing, refused or expiring', () => {
    expect(documentsToRequest(items).map(i => i.doc.key)).toEqual(['ifu', 'asf', 'cnib-gerant', 'rib']);
    const msg = kybRequestMessage('Kossi BTP', 'Faso Conseil', items);
    expect(msg).toContain('- Attestation de situation fiscale (expiré)');
    expect(msg).toContain('- Relevé d’identité bancaire (RIB)');
    expect(msg.startsWith('Bonjour Kossi BTP,')).toBe(true);
  });
});

describe('values read on KYB documents', () => {
  const TODAY = '2026-12-06';

  it('labels every value in French, and shows only the last 4 digits of an account', () => {
    for (const keys of Object.values(KYB_FIELDS)) for (const k of keys) expect(KYB_FIELD_LABEL[k]).toBeTruthy();
    expect(KYB_FIELDS.rccm.map(k => KYB_FIELD_LABEL[k])).toEqual(['Dénomination', 'Forme juridique', 'N° RCCM', 'Immatriculée le', 'Siège']);
    expect(KYB_FIELDS.rib.map(k => KYB_FIELD_LABEL[k])).toEqual(['Banque', 'Compte']);
    expect(kybValueLabel('account_last4', '1234')).toBe('•••• 1234');
    expect(kybValueLabel('capital', 1000000)).toBe('1 000 000 F CFA');
    expect(kybValueLabel('valid_until', '2027-02-01')).toBe('01/02/2027');
    expect(kybValueLabel('siege', null)).toBe('');
  });

  it('knows which types are read', () => {
    expect(kybFieldKeys('cnib-gerant')).toEqual(['full_name', 'id_number', 'expires_on']);
    expect(kybFieldKeys('autre')).toEqual([]);
    // every document the KYB file asks for is read
    const asked = new Set(Object.values(KYB_DOCS).flat().map(d => d.key));
    for (const key of asked) expect(kybFieldKeys(key).length, key).toBeGreaterThan(0);
  });

  it('normalises what the model reads', () => {
    expect(normaliseLast4('0123 4567 8901')).toBe('8901');
    expect(normaliseLast4('012345678901')).toBe('8901');
    // a whole RIB: its key (the last 2 digits) is not part of the account
    expect(normaliseLast4('BF042 01001 012345678901 23')).toBe('8901');
    // an IBAN in groups of 4, or with no spaces: the RIB key (23) is never taken for the account
    expect(normaliseLast4('BF42 BF04 2010 0101 2345 6789 0123')).toBe('8901');
    expect(normaliseLast4('BF42BF0420100101234567890123')).toBe('8901');
    expect(normaliseLast4('BF042010010123456789012 3')).toBe('8901');
    // a last group of 2 digits is the RIB key only after a whole account of 12 digits
    expect(normaliseLast4('0123456789 01')).toBe('8901');
    expect(normaliseLast4('0123 4567 8901 23')).toBe('8901');
    expect(normaliseLast4('12')).toBeNull();
    expect(normaliseLast4('n° 12 3')).toBeNull();
    expect(normaliseKybIfu('IFU N° 0001 2345-b')).toBe('00012345B');
    expect(normaliseRccm('rccm : bf oua 2019 b 1234')).toBe('BF-OUA-2019-B-1234');
    expect(normaliseRccm('BF/BBD/2020/A/77')).toBe('BF-BBD-2020-A-77');
    // the current OHADA shape: court number and a category with digits
    expect(normaliseRccm('RCCM : BF OUA 01 2019 B12 01234')).toBe('BF-OUA-01-2019-B12-01234');
    expect(kybCrossChecks('rccm', { rccm_number: 'BF-OUA-01-2019-B12-01234' }, TODAY)).toEqual([]);
    expect(normaliseFormeJuridique('S.A.R.L.')).toBe('SARL');
    expect(normaliseFormeJuridique('Société à responsabilité limitée unipersonnelle')).toBe('SARLU');
    expect(normaliseFormeJuridique('Entreprise individuelle')).toBe('EI');
    expect(normaliseFormeJuridique('Association')).toBe('Association');
    expect(normaliseRegime('Régime du réel normal d’imposition (RNI)')).toBe('RNI');
    expect(normaliseRegime('Contribution des micro-entreprises')).toBe('CME');
  });

  it('cross-checks dates, formats and the account', () => {
    expect(kybCrossChecks('rccm', { rccm_number: 'BF-OUA-2019-B-1234', registered_on: '2019-03-12' }, TODAY)).toEqual([]);
    expect(kybCrossChecks('rccm', { rccm_number: 'OUA 12', registered_on: '2027-01-01' }, TODAY)).toEqual(['rccm_number', 'registered_on']);
    expect(kybCrossChecks('ifu', { ifu_number: '1234' }, TODAY)).toEqual(['ifu_number']);
    expect(kybCrossChecks('asf', { issued_on: '2026-11-02', valid_until: '2026-10-01' }, TODAY)).toEqual(['issued_on', 'valid_until']);
    expect(kybCrossChecks('cnss', { issued_on: '2027-01-01' }, TODAY)).toEqual(['issued_on']);
    // an expired CNIB is a good reading; a CNIB valid for 30 years is not
    expect(kybCrossChecks('cnib', { expires_on: '2024-01-01' }, TODAY)).toEqual([]);
    expect(kybCrossChecks('cnib', { expires_on: '2056-01-01' }, TODAY)).toEqual(['expires_on']);
    expect(kybCrossChecks('statuts', { capital: 0 }, TODAY)).toEqual(['capital']);
    expect(kybCrossChecks('rib', { account_last4: '123456' }, TODAY)).toEqual(['account_last4']);
    // only the keys of the type are checked
    expect(kybCrossChecks('rib', { ifu_number: 'x' }, TODAY)).toEqual([]);
  });

  it('flags low confidence and failed checks, never a user correction', () => {
    const fields = { denomination: { source: 'ocr' as const, confidence: 0.79 }, siege: { source: 'ocr' as const, confidence: 0.99 }, registered_on: { source: 'user' as const } };
    expect(kybNeedsCheck('rccm', { denomination: 'K', siege: 'S', registered_on: '2030-01-01' }, fields, TODAY)).toEqual(['denomination']);
    expect(kybReadingStatus('rccm', { siege: 'S' }, fields, TODAY)).toBe('read');
    expect(kybReadingStatus('rccm', { denomination: 'K' }, fields, TODAY)).toBe('to_check');
    expect(kybReadingStatus('rccm', { denomination: null }, {}, TODAY)).toBe('unreadable');
    expect(KYB_READ_STATUS_LABEL.to_check).toBe('Lu : à vérifier');
  });
});
