import { describe, expect, it } from 'vitest';
import { clientDocumentCount, clientForm, clientPatch, ifuHint, previousValues } from '@/lib/client-edit';
import type { ClientRecord } from '@/lib/schemas';

// « Modifier le client » and its « Annuler » (src/lib/client-edit.ts).

const KB: ClientRecord = {
  code: 'KB', av: 'av-a', name: 'KOSSI BTP', contact: 'Awa Kossi', email: '—', phone: '70 00 00 00', city: 'Ouagadougou',
  invoices: 0, billed: 0, balance: 0, status: 'active', rccm: 'BF-OUA-2015-B-1201', clientType: 'PM',
};

describe('client edit', () => {
  it('fills the form from the record (« — » as empty) and saves it back', () => {
    const form = clientForm(KB);
    expect(form).toMatchObject({ name: 'KOSSI BTP', email: '', phone: '70 00 00 00', ifu: '', rccm: 'BF-OUA-2015-B-1201', clientType: 'PM', country: 'Burkina Faso' });
    expect(clientPatch({ ...form, name: '  KOSSI BTP SA ' })).toMatchObject({ name: 'KOSSI BTP SA', email: '—', city: 'Ouagadougou', ifu: '' });
  });
  it('keeps the values a change replaces, to put them back', () => {
    expect(previousValues(KB, { rccm: 'X', ifu: '1', status: 'inactive' })).toEqual({ rccm: 'BF-OUA-2015-B-1201', ifu: '', status: 'active' });
    expect(previousValues({ ...KB, clientType: undefined, ifu: '123' }, { clientType: 'PP' })).toEqual({ clientType: 'PM' });
  });
  it('counts the documents that keep a client from being deleted', () => {
    const data = { invoices: [{ client: 'KB' }, { client: 'SH' }], quotes: [{ client: 'KB' }], payments: [{ client: 'KB' }] };
    expect(clientDocumentCount('KB', data)).toBe(3);
    expect(clientDocumentCount('ZZ', data)).toBe(0);
  });
  it('says when the IFU is required', () => {
    expect(ifuHint('PM')).toBe('— requis');
    expect(ifuHint('PP')).toBe('— optionnel');
  });
});
