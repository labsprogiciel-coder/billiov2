import { describe, expect, it, vi } from 'vitest';

// « Supprimer » a draft invoice, with « Annuler » (20261218_invoice_draft_trash.sql): the words of the
// green lines and of the refusals, and the realtime list following the trash.
vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import { applyInvoiceRealtime, applyInvoiceTrash, duplicatedLine, invoiceTrashTopics, issuedLine, readTrashBroadcast, restoreRefusal, trashedLine, trashRefusal } from '@/lib/invoice-trash';
import type { Invoice } from '@/lib/schemas';

const NBSP = ' ';
const err = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});

describe('trashRefusal', () => {
  it('words each refusal of the database', () => {
    expect(trashRefusal(err('issued_invoice_locked', 'BL002'))).toBe('Une facture émise ne peut pas être supprimée. Annulez-la avec un avoir.');
    expect(trashRefusal(err('invoice_has_entries', 'BL002'))).toBe(`Cette facture a des paiements ou des écritures${NBSP}: elle ne peut pas être supprimée.`);
    expect(trashRefusal(err('invoice_trash_not_allowed', '42501'))).toBe('Seuls les administrateurs suppriment les brouillons des autres.');
    // An observer, or an admin of a suspended organisation: read only, not « only admins »
    expect(trashRefusal(err('invoice_trash_read_only', '42501'))).toBe(`Accès en lecture seule${NBSP}: ce brouillon ne peut pas être supprimé.`);
    expect(trashRefusal(err('invoice_not_found', 'P0002'))).toBe('Ce brouillon n’existe plus.');
    expect(trashRefusal(new Error('Failed to fetch'))).toBe('Le brouillon n’a pas pu être supprimé. Réessayez.');
    expect(trashRefusal(null)).toBe('Le brouillon n’a pas pu être supprimé. Réessayez.');
  });
  it('words a failed « Annuler »', () => {
    expect(restoreRefusal(err('invoice_not_found', 'P0002'))).toBe('Ce brouillon ne peut plus être rétabli.');
    expect(restoreRefusal(new Error('Failed to fetch'))).toBe('Le brouillon n’a pas pu être rétabli. Réessayez.');
  });
});

describe('green lines', () => {
  it('names what was done, with no-break spaces in amounts and before colons', () => {
    expect(trashedLine('Ets Kaboré', 236_000)).toEqual({ text: 'Brouillon supprimé', sub: `Ets Kaboré · 236${NBSP}000${NBSP}F${NBSP}CFA` });
    expect(duplicatedLine('FACT-2026-0031')).toEqual({ text: 'Brouillon créé', sub: 'copie de FACT-2026-0031' });
    expect(issuedLine('FACT-2026-0032')).toEqual({ text: 'Facture FACT-2026-0032 émise', sub: `Numéro légal attribué${NBSP}: elle ne peut plus être supprimée` });
  });
});

describe('applyInvoiceRealtime', () => {
  const a = { id: 'A', status: 'draft', subject: 'x', client: 'C', issued: '2026-12-01', due: '2026-12-15', amount: 1 } as Invoice;
  const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, client_code: 'C', issued_at: '2026-12-02', due_at: '2026-12-16', amount: 5, status: 'draft', ...extra });

  it('adds a new invoice once', () => {
    const next = applyInvoiceRealtime([a], 'INSERT', row('B'));
    expect(next.map(i => i.id)).toEqual(['B', 'A']);
    expect(applyInvoiceRealtime(next, 'INSERT', row('B'))).toBe(next);
  });
  it('drops a draft put in the trash', () => {
    expect(applyInvoiceRealtime([a], 'UPDATE', row('A', { deleted_at: '2026-12-08T10:00:00Z' }))).toEqual([]);
    // Not in the list: nothing to do
    const list = [a];
    expect(applyInvoiceRealtime(list, 'UPDATE', row('Z', { deleted_at: '2026-12-08T10:00:00Z' }))).toBe(list);
  });
  it('updates the invoices it has, and never adds one from an UPDATE', () => {
    expect(applyInvoiceRealtime([a], 'UPDATE', row('A', { amount: 9 }))[0]?.amount).toBe(9);
    // A late save of a draft just put in the trash does not bring it back
    const list = [a];
    expect(applyInvoiceRealtime(list, 'UPDATE', row('B'))).toBe(list);
  });
  it('ignores the late INSERT or UPDATE of a draft a broadcast said is in the trash', () => {
    const trashed = new Set(['B']);
    const list = [a];
    expect(applyInvoiceRealtime(list, 'INSERT', row('B'), null, trashed)).toBe(list);
    // Put back by « Annuler » in this tab: kept until the broadcast of its return
    const back = [a, { ...a, id: 'B' }];
    expect(applyInvoiceRealtime(back, 'UPDATE', row('B', { amount: 9 }), null, trashed)).toBe(back);
  });
  it('removes a deleted invoice', () => {
    expect(applyInvoiceRealtime([a], 'DELETE', {}, { id: 'A' })).toEqual([]);
    const list = [a];
    expect(applyInvoiceRealtime(list, 'DELETE', {}, { id: 'Z' })).toBe(list);
  });
});

describe('the trash broadcast (« invoice_trash »)', () => {
  const a = { id: 'A', status: 'draft', subject: 'x', client: 'C', issued: '2026-12-01', due: '2026-12-15', amount: 1 } as Invoice;
  const b = { ...a, id: 'B' };

  it('listens on the organisation\'s topic and on the user\'s own', () => {
    expect(invoiceTrashTopics('org-1', 'u-1')).toEqual(['invoices:org-1', 'invoices:org-1:u-1']);
  });
  it('drops a draft put in the trash elsewhere, even after its INSERT was seen (a failed quote conversion)', () => {
    const listed = applyInvoiceRealtime([a], 'INSERT', { id: 'B', client_code: 'C', issued_at: '2026-12-02', due_at: '2026-12-16', amount: 5, status: 'draft' });
    expect(listed.map(i => i.id)).toEqual(['B', 'A']);
    expect(applyInvoiceTrash(listed, { id: 'B', deleted_at: '2026-12-08T10:00:00Z' }).map(i => i.id)).toEqual(['A']);
    const list = [a];
    expect(applyInvoiceTrash(list, { id: 'Z', deleted_at: '2026-12-08T10:00:00Z' })).toBe(list);
  });
  it('leaves a draft taken back to be read again', () => {
    const list = [a, b];
    expect(applyInvoiceTrash(list, { id: 'C', deleted_at: null })).toBe(list);
    expect(readTrashBroadcast({ id: 'C', deleted_at: null })).toEqual({ id: 'C', trashed: false });
    expect(readTrashBroadcast({ id: 'B', deleted_at: '2026-12-08T10:00:00Z' })).toEqual({ id: 'B', trashed: true });
  });
  it('ignores what is not a broadcast of the trash', () => {
    const list = [a];
    for (const p of [null, undefined, 'B', {}, { id: 3, deleted_at: 'x' }, { id: '' }]) {
      expect(applyInvoiceTrash(list, p)).toBe(list);
      expect(readTrashBroadcast(p)).toBeNull();
    }
  });
});
