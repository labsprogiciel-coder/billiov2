import { describe, expect, it } from 'vitest';
import type { FieldMeta, VaultDocument } from '@/lib/vault';
import {
  addedDelta, docSubLine, doneSummary, doubtfulCell, filterChips, isToCheck, isVaultUnlinked, lastMonthShort, matchesFilter,
  matchesQuery, shortDate, todoSummary, vaultCards, vaultFigures, vaultGroupOf, vaultRowOrder, vaultSearchText,
} from '@/lib/vault-table';

const TODAY = '2026-12-07';
const NOW = new Date('2026-12-07T10:00:00');
const N = '\u00a0';
const ocr = (confidence: number): FieldMeta => ({ source: 'ocr', confidence, p_null: 0.01 });
const user: FieldMeta = { source: 'user', confidence: null, p_null: null, by: 'u', by_name: 'Awa', at: '2026-12-02T10:00:00Z' };

function doc(over: Partial<VaultDocument> = {}): VaultDocument {
  return {
    id: 'd', kind: 'recu', title: 'Reçu', fileName: 'r.jpg', filePath: 'org/r.jpg', mimeType: 'image/jpeg', sizeBytes: 10,
    fields: { amount_ttc: ocr(0.95) }, amountTtc: 1000, readStatus: 'read', links: { clientCode: 'C1' },
    uploadedAt: '2026-12-02T09:00:00Z', source: 'vault', ...over,
  };
}
const doubtful = (over: Partial<VaultDocument> = {}) =>
  doc({ readStatus: 'to_check', fields: { amount_ttc: ocr(0.5) }, amountTtc: 45500, ...over });
const unlinked = (over: Partial<VaultDocument> = {}) => doc({ links: {}, ...over });

describe('what waits', () => {
  it('to check: read with a doubt that is still there', () => {
    expect(isToCheck(doubtful(), TODAY)).toBe(true);
    // corrected since: no doubt left
    expect(isToCheck(doubtful({ fields: { amount_ttc: user } }), TODAY)).toBe(false);
    expect(isToCheck(doc(), TODAY)).toBe(false);
    expect(isToCheck(doubtful({ source: 'kyb' }), TODAY)).toBe(false);
  });

  it('unlinked: a vault document with no link, never a KYB file', () => {
    expect(isVaultUnlinked(unlinked())).toBe(true);
    expect(isVaultUnlinked(doc())).toBe(false);
    expect(isVaultUnlinked(unlinked({ source: 'kyb' }))).toBe(false);
  });

  it('groups: to check (even unlinked), then unlinked, then done', () => {
    expect(vaultGroupOf(doubtful({ links: {} }), TODAY)).toBe('check');
    expect(vaultGroupOf(unlinked(), TODAY)).toBe('unlinked');
    expect(vaultGroupOf(doc(), TODAY)).toBe('done');
  });

  it('orders to check, unlinked, then the others by date, newest first', () => {
    const rows = vaultRowOrder([
      doc({ id: 'old', docDate: '2026-10-01' }),
      unlinked({ id: 'u1', uploadedAt: '2026-12-01T00:00:00Z' }),
      doc({ id: 'new', docDate: '2026-11-28' }),
      doubtful({ id: 'c1' }),
      unlinked({ id: 'u2', uploadedAt: '2026-12-03T00:00:00Z' }),
      doc({ id: 'nodate', docDate: undefined, uploadedAt: '2026-11-30T00:00:00Z' }),
    ], TODAY);
    expect(rows.map(r => r.id)).toEqual(['c1', 'u2', 'u1', 'nodate', 'new', 'old']);
  });

  it('says what each group holds', () => {
    const rows = [doubtful(), doubtful({ links: {} }), unlinked(), unlinked(), doc()];
    expect(todoSummary(rows, TODAY)).toBe(`2${N}à vérifier · 2${N}non rattachés`);
    expect(todoSummary([unlinked()], TODAY)).toBe(`1${N}non rattaché`);
    expect(todoSummary([doubtful()], TODAY)).toBe(`1${N}à vérifier`);
    expect(doneSummary([doc(), doc()])).toBe(`2${N}documents · par date`);
    expect(doneSummary([doc()])).toBe(`1${N}document · par date`);
  });
});

describe('figures', () => {
  const docs = [
    doubtful({ uploadedAt: '2026-12-05T09:00:00Z' }),
    unlinked({ uploadedAt: '2026-12-03T09:00:00Z' }),
    doc({ uploadedAt: '2026-12-01T09:00:00Z', fields: { amount_ttc: user } }),
    doc({ uploadedAt: '2026-11-20T09:00:00Z' }),
    doc({ uploadedAt: '2026-10-20T09:00:00Z' }),
    unlinked({ source: 'kyb', uploadedAt: '2026-12-04T09:00:00Z' }),
  ];

  it('counts the Coffre’s own documents (not the KYB files)', () => {
    expect(vaultFigures(docs, NOW)).toEqual({
      toCheck: 1, unlinked: 1, addedThisMonth: 3, addedLastMonth: 1, readCleanThisMonth: 1, hasHistory: true,
    });
  });

  it('compares this month with the last one, once there is history', () => {
    expect(lastMonthShort(NOW)).toBe('nov.');
    expect(lastMonthShort(new Date('2026-01-10T10:00:00'))).toBe('déc.');
    expect(addedDelta({ addedThisMonth: 37, addedLastMonth: 28, hasHistory: true }, NOW)).toEqual({ text: `+9 vs${N}nov.`, tone: 'good' });
    expect(addedDelta({ addedThisMonth: 2, addedLastMonth: 5, hasHistory: true }, NOW)).toEqual({ text: `\u22123 vs${N}nov.`, tone: 'late' });
    expect(addedDelta({ addedThisMonth: 4, addedLastMonth: 4, hasHistory: true }, NOW)).toEqual({ text: `stable vs${N}nov.` });
    expect(addedDelta({ addedThisMonth: 4, addedLastMonth: 0, hasHistory: false }, NOW)).toBeUndefined();
  });

  it('gives each card its « sur quoi » line, and the two that filter', () => {
    const cards = vaultCards({ toCheck: 5, unlinked: 2, addedThisMonth: 37, addedLastMonth: 28, readCleanThisMonth: 31, hasHistory: true }, NOW);
    expect(cards.map(c => [c.label, c.value, c.unit, c.note, c.filter])).toEqual([
      ['À vérifier', 5, 'documents', 'valeurs lues par l’IA avec un doute', 'check'],
      ['Non rattachés', 2, 'documents', 'ni client, ni facture, ni écriture', 'unlinked'],
      ['Ajoutés ce mois', 37, 'documents', 'dont 31 lus sans doute', undefined],
    ]);
    expect(cards[2]!.delta).toEqual({ text: `+9 vs${N}nov.`, tone: 'good' });
    const none = vaultCards({ toCheck: 0, unlinked: 1, addedThisMonth: 0, addedLastMonth: 0, readCleanThisMonth: 0, hasHistory: false }, NOW);
    expect(none.map(c => [c.unit, c.note])).toEqual([
      ['document', 'aucune valeur douteuse'], ['document', 'ni client, ni facture, ni écriture'], ['document', 'aucun document ce mois'],
    ]);
    expect(none[2]!.delta).toBeUndefined();
  });
});

describe('filters', () => {
  const docs = [doubtful(), unlinked({ kind: 'releve' }), doc({ kind: 'facture_fournisseur' }), doc({ kind: 'contrat' })];

  it('the counters are the filters; rare types show once they have a document; Corbeille for those with a trash', () => {
    const chips = filterChips(docs, 3, TODAY);
    expect(chips.map(c => (c.count === undefined ? c.label : `${c.label} (${c.count})`))).toEqual([
      'Tous', 'À vérifier (1)', 'Non rattachés (1)', 'Factures fournisseur', 'Reçus', 'Relevés', 'Contrats', 'Corbeille (3)',
    ]);
    expect(filterChips(docs, null, TODAY).some(c => c.key === 'trash')).toBe(false);
  });

  it('matches a document', () => {
    expect(docs.filter(d => matchesFilter(d, 'check', TODAY))).toHaveLength(1);
    expect(docs.filter(d => matchesFilter(d, 'unlinked', TODAY))).toHaveLength(1);
    expect(docs.filter(d => matchesFilter(d, 'releve', TODAY))).toHaveLength(1);
    expect(docs.filter(d => matchesFilter(d, 'all', TODAY))).toHaveLength(4);
    expect(docs.filter(d => matchesFilter(d, 'trash', TODAY))).toHaveLength(0);
  });

  it('searches every word, without accents or case', () => {
    const text = vaultSearchText(doc({ title: 'Relevé Coris Bank novembre', supplierName: 'Coris' }), 'Facture FAC-0087');
    expect(matchesQuery(text, 'releve coris')).toBe(true);
    expect(matchesQuery(text, 'fac-0087')).toBe(true);
    expect(matchesQuery(text, 'coris shell')).toBe(false);
    expect(matchesQuery(text, '  ')).toBe(true);
  });
});

describe('cells', () => {
  it('writes short dates', () => {
    expect(shortDate('2026-12-05', TODAY)).toBe('05/12');
    expect(shortDate('2025-12-05', TODAY)).toBe('05/12/2025');
  });

  it('says what the AI read and what is doubtful, else who added it', () => {
    expect(docSubLine(doubtful(), TODAY)).toBe('lu par l’IA · montant incertain');
    expect(docSubLine(doubtful({ fields: { amount_ttc: ocr(0.5), doc_date: ocr(0.4) }, docDate: '2026-12-01' }), TODAY))
      .toBe('lu par l’IA · date incertaine (+1)');
    expect(docSubLine(doc(), TODAY)).toBe('lu par l’IA');
    expect(docSubLine(doc({ fields: {}, uploadedByName: 'Issa T.' }), TODAY)).toBe('ajouté par Issa T.');
    expect(docSubLine(doc({ readStatus: 'pending', fields: {} }), TODAY)).toBe('non lu');
    expect(docSubLine(doc({ source: 'kyb' }), TODAY)).toBe('dossier KYB du client');
  });

  it('highlights the doubtful value of the table only', () => {
    expect(doubtfulCell(doubtful(), 'amount_ttc', TODAY)).toBe(true);
    expect(doubtfulCell(doubtful(), 'doc_date', TODAY)).toBe(false);
    expect(doubtfulCell(doc(), 'amount_ttc', TODAY)).toBe(false);
  });
});
