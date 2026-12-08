import { describe, expect, it } from 'vitest';
import { PER_KIND, SEARCH_LIMIT, linkTargetSub, linkTargets, searchLinkTargets, type LinkSources } from '@/lib/vault-link-search';

const N = '\u00a0';
const sources: LinkSources = {
  clients: [{ code: 'C-CORIS', name: 'Coris Bank' }, { code: 'C-KAB', name: 'Ets Kaboré' }],
  invoices: [{ id: 'inv-87', ref: 'FAC-2026-0087', clientName: 'Coris Bank', amount: 128000, issued: '2026-12-02' }],
  entries: [{ id: 'e-198', piece: 'BQ-0198', label: 'Frais Coris Bank', date: '2026-11-30', lines: [{ d: 12500 }, { d: 0 }] }],
};

describe('Rattacher à…', () => {
  const targets = linkTargets(sources);

  it('suggests nothing before something is typed', () => {
    expect(searchLinkTargets(targets, '')).toEqual([]);
    expect(searchLinkTargets(targets, '   ')).toEqual([]);
  });

  it('finds clients, invoices and entries, labelled as on the board', () => {
    const found = searchLinkTargets(targets, 'Coris');
    expect(found.map(t => [t.title, linkTargetSub(t, '2026-12-07')])).toEqual([
      ['Coris Bank', 'client'],
      ['FAC-2026-0087 · Coris Bank', `facture · 128${N}000${N}F · 02/12`],
      ['BQ-0198 · Frais Coris Bank', `écriture · 12${N}500${N}F · 30/11`],
    ]);
    expect(found.map(t => t.link)).toEqual([
      { key: 'clientCode', id: 'C-CORIS' }, { key: 'invoiceId', id: 'inv-87' }, { key: 'journalEntryId', id: 'e-198' },
    ]);
    expect(found.map(t => t.short)).toEqual(['Coris Bank', 'FAC-2026-0087', 'BQ-0198']);
  });

  it('matches every word, by number too, without accents', () => {
    expect(searchLinkTargets(targets, 'kabore').map(t => t.title)).toEqual(['Ets Kaboré']);
    expect(searchLinkTargets(targets, '0087').map(t => t.title)).toEqual(['FAC-2026-0087 · Coris Bank']);
    expect(searchLinkTargets(targets, 'frais bq').map(t => t.title)).toEqual(['BQ-0198 · Frais Coris Bank']);
    expect(searchLinkTargets(targets, 'shell')).toEqual([]);
  });

  it('works before the entries are read', () => {
    expect(searchLinkTargets(linkTargets({ ...sources, entries: null }), 'coris').map(t => t.kind)).toEqual(['client', 'facture']);
  });

  it('keeps the list short, and every kind in it', () => {
    const many = linkTargets({
      clients: Array.from({ length: 10 }, (_, i) => ({ code: `C${i}`, name: `Sahel ${i}` })),
      invoices: Array.from({ length: 10 }, (_, i) => ({ id: `i${i}`, ref: `FAC-${i}`, clientName: 'Sahel', amount: 1, issued: '2026-12-01' })),
      entries: Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, piece: `AC-${i}`, label: 'Sahel', date: '2026-12-01', lines: [] })),
    });
    const found = searchLinkTargets(many, 'sahel');
    expect(found).toHaveLength(SEARCH_LIMIT);
    expect(found.filter(t => t.kind === 'client')).toHaveLength(PER_KIND);
    expect(found.filter(t => t.kind === 'facture')).toHaveLength(PER_KIND);
    expect(found.filter(t => t.kind === 'écriture')).toHaveLength(PER_KIND);
  });
});
