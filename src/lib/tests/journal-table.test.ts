// What the Journaux page shows (lot 4): order, figures, origin line, green line texts.
import { describe, expect, it } from 'vitest';
import type { JournalEntry } from '@/lib/accounting-data';
import {
  ddmm, draftsSummary, entryGap, entryOrigin, gapLabel, isBalanced, journalConfirm, journalFigures, journalOrder,
  journalStripItems,
} from '@/lib/journal-table';

const N = ' ';
const e = (id: string, date: string, posted: boolean, d: number, c: number, piece = `OD-${id}`, journal = 'OD'): JournalEntry =>
  ({ id, journal, date, piece, label: `Libellé ${id}`, posted, lines: [{ acct: '601', d, c: 0 }, { acct: '401', d: 0, c }] });

const TODAY = '2026-12-07';
const entries = [
  e('p1', '2026-12-04', true, 1_250_000, 1_250_000, 'BQ-0211', 'BQ'),
  e('d1', '2026-12-05', false, 750_000, 750_000, 'VE-2026-0145', 'VE'),
  e('d0', '2026-11-12', false, 450_000, 450_000),
  e('u1', '2026-11-28', false, 640_000, 615_000, 'BL-0457', 'AC'),
  e('p0', '2026-11-03', true, 2_000_000, 2_000_000),
  e('an', '2026-01-01', true, 9_000_000, 9_000_000, 'AN-2026'),
];

describe('journal table', () => {
  it('drafts first (unbalanced, then the oldest), then posted entries latest first', () => {
    expect(journalOrder(entries).map(x => x.id)).toEqual(['u1', 'd0', 'd1', 'p1', 'p0', 'an']);
  });

  it('balance and gap', () => {
    const u = entries[3];
    expect(isBalanced(u)).toBe(false);
    expect(entryGap(u)).toBe(25_000);
    expect(gapLabel(u)).toBe(`Écart 25${N}000${N}F`);
    expect(isBalanced(entries[0])).toBe(true);
  });

  it('origin line: where it comes from, or the piece typed by hand', () => {
    expect(entryOrigin({ piece: 'VE-2026-0145', journal: 'VE' })).toBe('origine : facture');
    expect(entryOrigin({ piece: 'REG-0001', journal: 'BQ' })).toBe('origine : règlement');
    expect(entryOrigin({ piece: 'BL-0457', journal: 'OD' })).toBe('pièce BL-0457');
    expect(entryOrigin({ piece: '', journal: 'OD' })).toBe('saisie manuelle');
  });

  it('group summary of the drafts', () => {
    const drafts = entries.filter(x => !x.posted);
    expect(draftsSummary(drafts, TODAY)).toBe(`3${N}écritures · 1${N}840${N}000${N}F${N}CFA · plus ancienne du 12/11 (25${N}j)`);
    expect(ddmm('2026-11-28')).toBe('28/11');
  });

  it('figures: drafts, movement of the exercise with its change, unbalanced entries', () => {
    const f = journalFigures(entries, TODAY);
    expect(f.drafts).toEqual({ count: 3, amount: 1_840_000, oldest: '2026-11-12', oldestDays: 25 });
    // The opening entry is not a movement; December to date (1–7) against November 1–7
    expect(f.movement).toMatchObject({ total: 3_250_000, month: 1_250_000, previous: 2_000_000, pct: -37, prevMonth: 11 });
    expect(f.control).toEqual({ count: 1, first: { ref: 'BL-0457', gap: 25_000 } });

    const strip = journalStripItems(f);
    expect(strip.map(s => s.label)).toEqual(['Brouillons', 'Mouvement total', 'Contrôle']);
    expect(strip[0]).toMatchObject({ value: 3, unit: 'écritures', note: `1${N}840${N}000${N}F${N}CFA · plus ancien du 12/11 (25${N}j)` });
    expect(strip[1]).toMatchObject({ value: '3,3 M', unit: 'F CFA', note: 'comptabilisé depuis le 01/01/2026', delta: { text: `−37${N}% vs nov.`, tone: 'late' } });
    expect(strip[2]).toMatchObject({ value: 1, unit: 'écart', note: `BL-0457 · 25${N}000${N}F`, tone: 'late' });
  });

  it('nothing waiting reads so', () => {
    const strip = journalStripItems(journalFigures([entries[0]], TODAY));
    expect(strip[0]).toMatchObject({ value: 0, note: 'tout est comptabilisé', tone: 'good' });
    expect(strip[1].delta).toBeUndefined();
    expect(strip[2]).toMatchObject({ value: 0, note: 'toutes les écritures sont équilibrées', tone: 'good' });
  });

  it('green line texts', () => {
    expect(journalConfirm('post', { piece: 'VT-2026-0142', label: 'x' }, 8))
      .toEqual({ text: 'VT-2026-0142 comptabilisée', sub: `Rejoint «${N}Comptabilisées${N}» dans 8${N}s` });
    expect(journalConfirm('delete', { piece: '', label: 'Achat' }, 8).text).toBe('Brouillon Achat supprimé');
  });
});
