import { describe, expect, it } from 'vitest';
import type { VaultDocument } from '@/lib/vault';
import {
  TRASH_DAYS, daysUntilPurge, docName, linkConfirm, purgeDay, purgeLine, restoreConfirm, trashConfirm, trashRefusal,
} from '@/lib/vault-trash';

const N = '\u00a0';
const NOW = new Date('2026-12-07T10:00:00');

function doc(over: Partial<VaultDocument> = {}): VaultDocument {
  return {
    id: 'd', kind: 'recu', title: 'Photo reçu Shell', fileName: 'shell.jpg', filePath: 'org/shell.jpg', mimeType: 'image/jpeg',
    sizeBytes: 10, fields: {}, readStatus: 'read', links: {}, uploadedAt: '2026-12-01T09:00:00Z', source: 'vault', ...over,
  };
}

describe('the trash', () => {
  it('keeps a document 15 days', () => {
    expect(TRASH_DAYS).toBe(15);
    expect(purgeDay(new Date('2026-12-07T10:00:00').toISOString())).toBe('2026-12-22');
    expect(daysUntilPurge(new Date('2026-12-07T10:00:00').toISOString(), NOW)).toBe(15);
    expect(daysUntilPurge(new Date('2026-11-23T10:00:00').toISOString(), NOW)).toBe(1);
    expect(daysUntilPurge(new Date('2026-11-01T10:00:00').toISOString(), NOW)).toBe(0);
  });

  it('says until when', () => {
    const at = new Date('2026-12-07T10:00:00').toISOString();
    expect(purgeLine(at, NOW)).toBe(`Supprimé définitivement le 22/12 (dans 15${N}jours)`);
    expect(purgeLine(at, NOW, true)).toBe(`Supprimée définitivement le 22/12 (dans 15${N}jours)`);
    expect(purgeLine(new Date('2026-11-23T10:00:00').toISOString(), NOW)).toBe(`Supprimé définitivement le 08/12 (dans 1${N}jour)`);
    expect(purgeLine(new Date('2026-11-22T10:00:00').toISOString(), NOW)).toBe('Supprimé définitivement le 07/12 (aujourd’hui)');
  });
});

describe('the green lines', () => {
  it('names a document by its kind and supplier, with the right agreement', () => {
    expect(docName(doc({ kind: 'facture_fournisseur', supplierName: 'CIMAF' }))).toEqual({ name: 'Facture fournisseur CIMAF', feminine: true });
    expect(docName(doc({ supplierName: 'Shell' }))).toEqual({ name: 'Reçu Shell', feminine: false });
    expect(docName(doc())).toEqual({ name: `Document «${N}Photo reçu Shell${N}»`, feminine: false });
    expect(docName(doc({ kind: 'autre', supplierName: 'X' }))).toEqual({ name: `Document «${N}Photo reçu Shell${N}»`, feminine: false });
  });

  it('after Supprimer', () => {
    const at = new Date('2026-12-07T10:00:00').toISOString();
    expect(trashConfirm(doc({ kind: 'facture_fournisseur', supplierName: 'CIMAF' }), at, NOW)).toEqual({
      text: 'Facture fournisseur CIMAF déplacée dans la corbeille',
      sub: `Supprimée définitivement le 22/12 (dans 15${N}jours)`,
    });
    expect(trashConfirm(doc({ supplierName: 'Shell' }), at, NOW).text).toBe('Reçu Shell déplacé dans la corbeille');
  });

  it('after a link, and after Restaurer', () => {
    const cimaf = doc({ kind: 'facture_fournisseur', supplierName: 'CIMAF' });
    expect(linkConfirm(cimaf, 'AC-0057', false)).toEqual({
      text: 'Facture fournisseur CIMAF rattachée à AC-0057', sub: `Rejoint «${N}Traités${N}» dans 8${N}s`,
    });
    expect(linkConfirm(cimaf, 'AC-0057', true).sub).toBe(`Reste dans «${N}À traiter${N}» : une valeur est à vérifier`);
    expect(restoreConfirm(cimaf)).toEqual({ text: 'Facture fournisseur CIMAF restaurée', sub: 'De retour dans le Coffre' });
  });

  it('puts the database’s refusals in words', () => {
    expect(trashRefusal({ message: 'document_trash_admins_only' })).toBe('Seuls les administrateurs peuvent supprimer un document.');
    expect(trashRefusal({ message: 'document_not_found' })).toMatch(/introuvable/);
    expect(trashRefusal(new Error('network'))).toBeNull();
  });
});
