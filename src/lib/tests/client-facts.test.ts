import { describe, expect, it } from 'vitest';
import { clientFacts, takePatch, type ClientFactsRecord, type FactRow } from '@/lib/client-facts';
import { fiscalDivisionGroup, matchFiscalDivision } from '@/lib/fiscal-divisions';
import type { ClientDocument, KybFieldMetas, KybValues } from '@/lib/kyb';

// One line per fact on the client record: the record merged with what its KYB pieces say, each with its proof.

const today = '2026-12-06';

function kybDoc(docType: string, values: KybValues, over: Partial<ClientDocument> = {}): ClientDocument {
  const fields: KybFieldMetas = {};
  for (const k of Object.keys(values) as (keyof KybValues)[]) fields[k] = { source: 'ocr', confidence: 0.95, p_null: 0.01 };
  return {
    id: `id-${docType}`, clientCode: 'KB', docType, filePath: `org/KB/${docType}.pdf`, fileName: `${docType}.pdf`,
    status: 'verified', readStatus: 'read', readValues: values, readFields: fields, ...over,
  };
}

const RECORD: ClientFactsRecord = {
  name: 'KOSSI BTP', ifu: '00012345B', rccm: 'BF-OUA-2019-B-1234', taxRegime: 'RSI', fiscalDivision: 'DCI Ouaga 3',
  city: 'Ouagadougou', country: 'Burkina Faso', contact: 'Awa Kossi', email: 'awa@kossi.bf', phone: '70 00 00 00',
};

const RCCM = kybDoc('rccm', {
  denomination: 'KOSSI BTP', forme_juridique: 'SARL', rccm_number: 'BF-OUA-2019-B-1234', registered_on: '2019-03-12',
  siege: 'Ouagadougou, secteur 15',
});
const IFU = kybDoc('ifu', { ifu_number: '00012345B', regime: 'RSI', division_fiscale: 'DCI Ouaga III' });
const STATUTS = kybDoc('statuts', { capital: 1000000, gerant: 'KOSSI Ibrahim' });

const facts = (docs: ClientDocument[], record: Partial<ClientFactsRecord> = {}, type: 'PM' | 'PC' | 'PP' | 'CC' = 'PM') =>
  clientFacts({ ...RECORD, ...record }, type, docs, today);
const row = (rows: FactRow[], id: string) => rows.find(r => r.id === id);

describe('a value the piece confirms', () => {
  it('shows the record with « ✓ <piece> », naming the piece', () => {
    const f = facts([RCCM, IFU]);
    expect(row(f.identity, 'rccm')).toMatchObject({ value: 'BF-OUA-2019-B-1234', proof: { kind: 'match', text: '✓ RCCM', title: 'Conforme à l’extrait RCCM' } });
    expect(row(f.identity, 'name')).toMatchObject({ label: 'Dénomination', value: 'KOSSI BTP', proof: { kind: 'match', text: '✓ RCCM' } });
    expect(row(f.fiscal, 'ifu')).toMatchObject({ label: 'IFU', value: '00012345B', proof: { text: '✓ IFU' } });
    expect(row(f.fiscal, 'regime')!.proof!.text).toBe('✓ IFU');
    // The tax office written another way (« III », « Ouaga ») is the record's code
    expect(row(f.fiscal, 'division')).toMatchObject({ value: 'DCI Ouaga 3', proof: { text: '✓ IFU' } });
  });

  it('compares the usual ways of writing them', () => {
    const f = facts([RCCM, IFU], { ifu: '00012345 B', rccm: 'RC BF OUA 2019 B 01234', taxRegime: 'rsi', name: 'Ets Kossi BTP' });
    expect(row(f.identity, 'rccm')!.proof!.kind).toBe('match');
    expect(row(f.fiscal, 'ifu')!.proof!.kind).toBe('match');
    expect(row(f.fiscal, 'regime')!.proof!.kind).toBe('match');
    expect(row(f.identity, 'name')!.proof!.kind).toBe('match');
  });
});

describe('a value only the piece gives', () => {
  it('shows it with « ✦ lu », in the order of the record', () => {
    const f = facts([RCCM, STATUTS]);
    expect(f.identity.map(r => r.label)).toEqual(['Dénomination', 'Forme juridique', 'RCCM', 'Immatriculée le', 'Siège', 'Capital']);
    for (const id of ['forme', 'registered', 'capital']) {
      expect(row(f.identity, id)!.proof).toMatchObject({ kind: 'read', text: '✦ lu' });
    }
    expect(row(f.identity, 'capital')!.proof!.title).toBe('Lu sur les statuts');
    expect(row(f.identity, 'registered')!.value).toBe('12/03/2019');
    expect(row(f.identity, 'capital')!.value).toBe('1 000 000 F CFA');
  });

  it('leaves out the name line when no piece speaks of it (the header has it)', () => {
    expect(row(facts([IFU]).identity, 'name')).toBeUndefined();
    expect(facts([]).identity.map(r => r.id)).toEqual(['rccm']);
  });
});

describe('a record left empty', () => {
  it('shows the value read with « ✦ lu » and offers to take it into the record, without filling it', () => {
    const f = facts([RCCM, IFU], { rccm: '', ifu: '', taxRegime: '', fiscalDivision: '' });
    const rccm = row(f.identity, 'rccm')!;
    expect(rccm).toMatchObject({ value: 'BF-OUA-2019-B-1234', proof: { kind: 'read' }, take: { field: 'rccm', value: 'BF-OUA-2019-B-1234' } });
    expect(row(f.fiscal, 'ifu')!.take).toMatchObject({ field: 'ifu', value: '00012345B' });
    expect(row(f.fiscal, 'regime')!.take).toMatchObject({ field: 'taxRegime', value: 'RSI' });
    // The tax office by its code, shown by its label
    expect(row(f.fiscal, 'division')).toMatchObject({ value: 'DCI Ouaga 3', take: { field: 'fiscalDivision', value: 'DCI Ouaga 3' } });
    expect(takePatch(rccm.take!)).toEqual({ rccm: 'BF-OUA-2019-B-1234' });
    expect(f.ifuMissing).toBe(true);
  });

  it('offers nothing to take when the value read fits none of the record’s choices', () => {
    const ifu = kybDoc('ifu', { ifu_number: '00012345B', regime: 'Régime du bénéfice forfaitaire', division_fiscale: 'DME Ouaga I' });
    const f = facts([ifu], { taxRegime: '', fiscalDivision: '' });
    expect(row(f.fiscal, 'regime')).toMatchObject({ value: 'Régime du bénéfice forfaitaire', proof: { kind: 'read' } });
    expect(row(f.fiscal, 'regime')!.take).toBeUndefined();
    expect(row(f.fiscal, 'division')).toMatchObject({ value: 'DME Ouaga I', proof: { kind: 'read' } });
    expect(row(f.fiscal, 'division')!.take).toBeUndefined();
  });
});

describe('a difference with the piece', () => {
  it('keeps the record, says what the piece says, and offers to take it', () => {
    const f = facts([RCCM, IFU], { rccm: 'BF-OUA-2015-B-1201', ifu: '00012345A', taxRegime: 'RNI', fiscalDivision: 'DCI Ouaga 1' });
    const rccm = row(f.identity, 'rccm')!;
    expect(rccm.value).toBe('BF-OUA-2015-B-1201');
    expect(rccm.proof).toBeUndefined();
    expect(rccm.mismatch).toMatchObject({
      says: 'L’extrait RCCM indique', recordValue: 'BF-OUA-2015-B-1201', read: { value: 'BF-OUA-2019-B-1234', key: 'rccm_number' },
      take: { field: 'rccm', value: 'BF-OUA-2019-B-1234' },
    });
    expect(row(f.fiscal, 'ifu')!.mismatch).toMatchObject({ says: 'L’attestation IFU indique', take: { field: 'ifu', value: '00012345B' } });
    expect(row(f.fiscal, 'regime')!.mismatch!.take).toEqual({ field: 'taxRegime', value: 'RSI' });
    expect(row(f.fiscal, 'division')!.mismatch!.take).toEqual({ field: 'fiscalDivision', value: 'DCI Ouaga 3' });
  });

  it('is hidden while the record still holds the value someone kept', () => {
    const ifu = kybDoc('ifu', { ifu_number: '00012345B' });
    ifu.readFields.ifu_number = { ...ifu.readFields.ifu_number!, kept: { value: '00012345 A', by_name: 'Awa', at: '2026-12-05T10:00:00Z' } };
    const kept = row(facts([ifu], { ifu: '00012345A' }).fiscal, 'ifu')!;
    expect(kept.mismatch).toBeUndefined();
    expect(kept.kept).toMatchObject({ byName: 'Awa', read: { value: '00012345B' } });
    // The record changed since: the difference shows again
    const changed = row(facts([ifu], { ifu: '00012399C' }).fiscal, 'ifu')!;
    expect(changed.kept).toBeUndefined();
    expect(changed.mismatch).toBeDefined();
  });

  it('is hidden too when the record kept is a tax office or a regime the comparison cannot map', () => {
    const ifu = kybDoc('ifu', { regime: 'RSI', division_fiscale: 'DCI Ouaga 3' });
    ifu.readFields.regime = { ...ifu.readFields.regime!, kept: { value: 'Forfait', by_name: 'Awa' } };
    ifu.readFields.division_fiscale = { ...ifu.readFields.division_fiscale!, kept: { value: 'DME Ouaga I', by_name: 'Awa' } };
    const record = { taxRegime: 'Forfait', fiscalDivision: 'DME  Ouaga I' };
    // a difference before the keep (the value read maps, the record's does not)
    const before = kybDoc('ifu', { regime: 'RSI', division_fiscale: 'DCI Ouaga 3' });
    expect(row(facts([before], record).fiscal, 'regime')!.mismatch).toBeDefined();
    expect(row(facts([before], record).fiscal, 'division')!.mismatch).toBeDefined();
    const f = facts([ifu], record);
    for (const id of ['regime', 'division']) {
      expect(row(f.fiscal, id)!.mismatch).toBeUndefined();
      expect(row(f.fiscal, id)!.kept).toMatchObject({ byName: 'Awa' });
    }
    // The record changed since: the difference shows again
    const changed = facts([ifu], { taxRegime: 'Autre', fiscalDivision: 'DME Ouaga II' });
    expect(row(changed.fiscal, 'regime')!.mismatch).toBeDefined();
    expect(row(changed.fiscal, 'division')!.mismatch).toBeDefined();
  });

  it('never compares a tax office or a regime that fits none of the record’s choices: information only', () => {
    const ifu = kybDoc('ifu', { regime: 'Forfait', division_fiscale: 'DME Ouaga I' });
    const f = facts([ifu], { taxRegime: 'RNI', fiscalDivision: 'DME du Centre 1' });
    for (const id of ['regime', 'division']) {
      const r = row(f.fiscal, id)!;
      expect(r.mismatch).toBeUndefined();
      expect(r.proof).toBeUndefined();
      expect(r.info).toMatchObject({ on: 'l’attestation IFU' });
    }
    expect(row(f.fiscal, 'division')!.value).toBe('DME du Centre 1');
    expect(row(f.fiscal, 'division')!.info!.value).toBe('DME Ouaga I');
  });
});

describe('a value read with a doubt', () => {
  it('shows apart, never as a ✓ nor as a difference, until someone confirms it', () => {
    const ifu = kybDoc('ifu', { ifu_number: '00012345B' }, { readStatus: 'to_check' });
    ifu.readFields.ifu_number = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    for (const record of ['00012345B', '00012345A', '']) {
      const r = row(facts([ifu], { ifu: record }).fiscal, 'ifu')!;
      expect(r.proof).toBeUndefined();
      expect(r.mismatch).toBeUndefined();
      expect(r.take).toBeUndefined();
      expect(r.value).toBe(record);
      expect(r.doubts).toEqual([expect.objectContaining({ key: 'ifu_number', value: '00012345B', on: 'l’attestation IFU', label: 'IFU', doc: ifu })]);
    }
    // Confirmed by someone: compared like any value
    const confirmed = kybDoc('ifu', { ifu_number: '00012345B' });
    confirmed.readFields.ifu_number = { source: 'user', confidence: null, p_null: null, by_name: 'Awa' };
    expect(row(facts([confirmed], { ifu: '00012345A' }).fiscal, 'ifu')!.mismatch).toBeDefined();
  });

  it('flags a value caught by a cross-check, and a doubtful date of a piece under its validity', () => {
    const rccm = kybDoc('rccm', { rccm_number: 'not an rccm', registered_on: '2019-03-12' });
    expect(row(facts([rccm]).identity, 'rccm')!.doubts).toHaveLength(1);
    const asf = kybDoc('asf', { issued_on: '2026-11-02', valid_until: '2027-02-01' }, { expiresOn: '2027-02-01' });
    asf.readFields.valid_until = { source: 'ocr', confidence: 0.4 };
    expect(row(facts([asf]).fiscal, 'asf')).toMatchObject({
      label: 'Situation fiscale', value: 'À jour · jusqu’au 01/02/2027', tone: 'ok',
      doubts: [expect.objectContaining({ key: 'valid_until', label: 'Valable jusqu’au (ASF)', value: '01/02/2027' })],
    });
  });
});

describe('only finished readings', () => {
  it('ignores a reading under way or failed, but shows what a user set', () => {
    const reading = kybDoc('ifu', { ifu_number: '00012345A' }, { readStatus: 'reading', readAt: new Date().toISOString() });
    expect(row(facts([reading]).fiscal, 'ifu')).toMatchObject({ value: '00012345B', doubts: [] });
    expect(row(facts([reading]).fiscal, 'ifu')!.mismatch).toBeUndefined();
    const set = kybDoc('ifu', { ifu_number: '00012345A' }, { readStatus: 'unreadable' });
    set.readFields.ifu_number = { source: 'user', confidence: null, p_null: null, by_name: 'Awa' };
    expect(row(facts([set]).fiscal, 'ifu')!.mismatch).toBeDefined();
  });

  it('only reads the pieces the client’s type asks for', () => {
    // a person (PP) has no RCCM to read
    expect(facts([RCCM], {}, 'PP').identity.map(r => r.id)).toEqual(['rccm']);
  });
});

describe('the address', () => {
  it('confirms the city loosely from the head office, never as a difference, and hides the city then', () => {
    const f = facts([RCCM]);
    expect(row(f.identity, 'siege')).toMatchObject({ value: 'Ouagadougou, secteur 15', proof: { kind: 'match', text: '✓ RCCM' } });
    expect(row(f.contact, 'city')).toBeUndefined();
    // the country stays: the head office read rarely names it
    expect(row(f.contact, 'country')!.value).toBe('Burkina Faso');
    expect(f.contact.map(r => r.label)).toEqual(['Contact principal', 'E-mail', 'Téléphone', 'Pays']);
    const elsewhere = facts([RCCM], { city: 'Bobo-Dioulasso' });
    expect(row(elsewhere.identity, 'siege')).toMatchObject({ proof: { kind: 'read' } });
    expect(row(elsewhere.identity, 'siege')!.mismatch).toBeUndefined();
    // …and the record's city stays: a head office elsewhere never hides it
    expect(row(elsewhere.contact, 'city')!.value).toBe('Bobo-Dioulasso, Burkina Faso');
    // No city on the record: the head office read is enough
    expect(row(facts([RCCM], { city: '' }).contact, 'city')).toBeUndefined();
    expect(row(facts([RCCM], { city: '' }).contact, 'country')!.value).toBe('Burkina Faso');
    expect(row(facts([RCCM], { country: '' }).contact, 'country')).toBeUndefined();
    expect(row(elsewhere.contact, 'country')).toBeUndefined();
    // No head office read: the city stays
    expect(row(facts([]).contact, 'city')!.value).toBe('Ouagadougou, Burkina Faso');
  });
});

describe('tax and social', () => {
  it('says a required piece is missing, and nothing of a piece the type does not ask for', () => {
    const f = facts([kybDoc('asf', {}, { expiresOn: '2027-02-01' })]);
    expect(row(f.fiscal, 'asf')!.value).toBe('À jour · jusqu’au 01/02/2027');
    expect(row(f.fiscal, 'cnss')).toMatchObject({ value: 'Pièce manquante', tone: 'muted' });
    expect(row(facts([], {}, 'PC').fiscal, 'cnss')).toBeUndefined();
    expect(facts([], { ifu: '', rccm: '', taxRegime: '', fiscalDivision: '' }, 'PP').fiscal).toEqual([]);
  });
});

describe('Gérant · Banque', () => {
  it('sums up the manager and the bank on one line', () => {
    const p = facts([kybDoc('cnib-gerant', { full_name: 'KOSSI Ibrahim', expires_on: '2030-09-30' }, { expiresOn: '2030-09-30' }),
      kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '0421' })]).person!;
    expect(p.title).toBe('Gérant · Banque');
    expect(p.summary).toBe('KOSSI Ibrahim · CNIB valide · Coris Bank •••• 0421');
    expect(p.rows.map(r => [r.label, r.value])).toEqual([['Gérant', 'KOSSI Ibrahim'], ['Expire le', '30/09/2030'], ['Banque', 'Coris Bank'], ['Compte', '•••• 0421']]);
    expect(p.attention).toBe(false);
  });

  it('never shows a digit of the account but its last 4, nor any digit in the bank’s name', () => {
    const p = facts([kybDoc('rib', { bank_name: 'Coris Bank 0123 4567', account_last4: '012345678901' })]).person!;
    // an account that is not 4 digits is caught by the cross-check: a doubt, out of the summary, still cut to 4 digits
    expect(p.summary).toBe('Coris Bank');
    expect(p.rows.find(r => r.label === 'Compte')!.doubts[0]!.value).toBe('•••• 8901');
    const text = JSON.stringify(p.rows.map(r => [r.value, r.doubts.map(d => d.value)])) + p.summary;
    expect(text).not.toMatch(/\d{5,}/);
    expect(text).not.toContain('0123');
    expect(text).not.toContain('4567');
  });

  it('names the person’s piece for a person, flags a doubt, and is left out without any piece', () => {
    const cnib = kybDoc('cnib', { full_name: 'OUEDRAOGO Awa' }, { readStatus: 'to_check' });
    cnib.readFields.full_name = { source: 'ocr', confidence: 0.3 };
    const p = facts([cnib], {}, 'PP').person!;
    expect(p.title).toBe('Pièce d’identité');
    expect(p.attention).toBe(true);
    expect(p.rows[0]!.doubts).toHaveLength(1);
    expect(facts([RCCM]).person).toBeNull();
    // Read from the articles when no identity piece names the manager
    expect(facts([STATUTS]).person).toMatchObject({ title: 'Gérant · Banque', summary: 'KOSSI Ibrahim' });
  });
});

describe('Division fiscale', () => {
  it('shows the group of the record’s tax office, above it, with « ✓ IFU » when the office read is the same', () => {
    const f = facts([IFU]);
    expect(f.fiscal.map(r => r.id).slice(0, 4)).toEqual(['ifu', 'regime', 'division-group', 'division']);
    expect(row(f.fiscal, 'division-group')).toMatchObject({
      label: 'Division fiscale', value: 'DCI', proof: { kind: 'match', text: '✓ IFU', title: 'Conforme à l’attestation IFU (division)' },
    });
    expect(row(f.fiscal, 'division')!.proof).toMatchObject({ text: '✓ IFU' });
    // Without a piece: the record's group alone
    expect(row(facts([]).fiscal, 'division-group')).toMatchObject({ value: 'DCI', proof: undefined });
    expect(row(facts([], { fiscalDivision: 'DGE' }).fiscal, 'division-group')!.value).toBe('DGE');
  });

  it('shows the group of the office read when the record is empty, and nothing when it maps to none', () => {
    const read = kybDoc('ifu', { division_fiscale: 'DME du centre I' });
    const fromRead = row(facts([read], { fiscalDivision: '' }).fiscal, 'division-group')!;
    expect(fromRead).toMatchObject({ value: 'DME', proof: { kind: 'read', text: '✦ lu' } });
    expect(fromRead.take).toBeUndefined();
    expect(fromRead.mismatch).toBeUndefined();
    const unmapped = kybDoc('ifu', { division_fiscale: 'DME Ouaga I' });
    expect(row(facts([unmapped], { fiscalDivision: '' }).fiscal, 'division-group')).toBeUndefined();
    expect(row(facts([], { fiscalDivision: '' }).fiscal, 'division-group')).toBeUndefined();
    // The record set, an office read that maps to none: the record's group, no proof
    expect(row(facts([unmapped], { fiscalDivision: 'DME du Centre 1' }).fiscal, 'division-group')).toMatchObject({ value: 'DME', proof: undefined });
  });

  it('confirms the group of another office of the same group, the difference staying on « Service des impôts »', () => {
    const f = facts([IFU], { fiscalDivision: 'DCI Ouaga 1' });
    const group = row(f.fiscal, 'division-group')!;
    expect(group).toMatchObject({ value: 'DCI', proof: { text: '✓ IFU' } });
    expect(group.mismatch).toBeUndefined();
    expect(row(f.fiscal, 'division')!.mismatch).toBeDefined();
    // Another group: no proof, and still no difference on this row
    const other = row(facts([IFU], { fiscalDivision: 'DME du Centre 2' }).fiscal, 'division-group')!;
    expect(other).toMatchObject({ value: 'DME', proof: undefined });
    expect(other.mismatch).toBeUndefined();
  });

  it('proves nothing with a doubtful office read', () => {
    const ifu = kybDoc('ifu', { division_fiscale: 'DCI Ouaga III' }, { readStatus: 'to_check' });
    ifu.readFields.division_fiscale = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    expect(row(facts([ifu]).fiscal, 'division-group')).toMatchObject({ value: 'DCI', proof: undefined, doubts: [] });
    expect(row(facts([ifu], { fiscalDivision: '' }).fiscal, 'division-group')).toBeUndefined();
    // The doubt itself shows on « Service des impôts »
    expect(row(facts([ifu]).fiscal, 'division')!.doubts).toHaveLength(1);
  });

  it('names the group by the code of its label', () => {
    expect(fiscalDivisionGroup('DGE')).toBe('DGE');
    expect(fiscalDivisionGroup('DCI de Ouagadougou III')).toBe('DCI');
    expect(fiscalDivisionGroup('DRI du Sahel')).toBe('DRI');
    expect(fiscalDivisionGroup('DPI du Tuy')).toBe('DPI');
    expect(fiscalDivisionGroup('DME Ouaga I')).toBeNull();
    expect(fiscalDivisionGroup('')).toBeNull();
  });
});

describe('matchFiscalDivision', () => {
  it('maps a tax office written on a piece to the record’s choice, never by guessing', () => {
    expect(matchFiscalDivision('DCI Ouaga 3')).toBe('DCI Ouaga 3');
    expect(matchFiscalDivision('DCI de Ouagadougou III')).toBe('DCI Ouaga 3');
    expect(matchFiscalDivision('Direction des Grandes Entreprises')).toBe('DGE');
    expect(matchFiscalDivision('DRI de l’Est')).toBe("DRI de l'Est");
    expect(matchFiscalDivision('DME du centre I')).toBe('DME du Centre 1');
    expect(matchFiscalDivision('DME Ouaga I')).toBeNull();
    expect(matchFiscalDivision('')).toBeNull();
  });
});
