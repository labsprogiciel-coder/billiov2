// The Fiscalité band (tax-strip.ts): the exercise's figures, a change pill against the same days of
// last month when there is something to compare with, and a grey « sur quoi » line on each.
import { describe, expect, it } from 'vitest';
import type { Deadline, TaxLine } from '@/lib/tax-calendar';
import { monthOverMonth, monthPill, postedAmounts, taxStripItems, type TaxStripInput } from '@/lib/tax-strip';

const N = ' ';
const M = '−';
const line = (date: string, type: TaxLine['type'], tvaAmount: number): TaxLine =>
  ({ entryId: date, journal: type === 'collected' ? 'VE' : 'AC', label: '', piece: '', date, htBase: 0, tvaAmount, tvaRate: 0.18, type });
const dl = (key: string, date: string, status: Deadline['status'], label = key): Deadline =>
  ({ key, label, short: key, date, amount: 0, category: 'x', status });

const base: TaxStripInput = {
  today: '2026-12-08', year: 2026, canInvoiceTVA: true,
  taxLines: [
    line('2026-11-03', 'collected', 1_000_000), line('2026-11-20', 'collected', 500_000), line('2026-12-05', 'collected', 1_200_000),
    line('2026-11-04', 'deductible', 400_000), line('2026-12-02', 'deductible', 300_000),
  ],
  withheld: [],
  collected: 2_700_000, deductible: 700_000, netDue: 2_000_000, collectedCount: 3, deductibleCount: 2,
  revenue: [], periodRevenue: 0, isEstimate: 1_100_000, taxableProfit: 4_000_000,
  payroll: [], iuts: 0, tpa: 0, sp: 0,
  late: [], olderUnmarked: [], pending: [], nextUpcoming: undefined,
};
const byLabel = (items: ReturnType<typeof taxStripItems>, label: string) => items.find(i => i.label === label)!;

describe('monthOverMonth', () => {
  it('sets this month so far against the same days of last month (January against December)', () => {
    const rows = [{ date: '2026-11-03', amount: 10 }, { date: '2026-11-20', amount: 99 }, { date: '2026-12-05', amount: 12 }];
    expect(monthOverMonth(rows, '2026-12-08')).toEqual({ month: 12, previous: 10, prevMonth: 11 });
    expect(monthOverMonth([{ date: '2025-12-02', amount: 5 }, { date: '2026-01-03', amount: 4 }], '2027-01-05').prevMonth).toBe(12);
    expect(monthOverMonth([{ date: '2025-12-02', amount: 5 }, { date: '2026-01-03', amount: 4 }], '2026-01-05')).toEqual({ month: 4, previous: 5, prevMonth: 12 });
  });

  it('no pill without last month; red when more to pay', () => {
    expect(monthPill({ month: 5, previous: 0, prevMonth: 11 })).toBeUndefined();
    expect(monthPill({ month: 12, previous: 10, prevMonth: 11 })).toEqual({ text: `+20${N}% vs nov.`, tone: 'good' });
    expect(monthPill({ month: 12, previous: 10, prevMonth: 11 }, false)).toEqual({ text: `+20${N}% vs nov.`, tone: 'late' });
  });
});

describe('taxStripItems', () => {
  it('VAT figures: the exercise, the change against last month, what they cover', () => {
    const items = taxStripItems(base);
    expect(items.map(i => i.label)).toEqual([
      'TVA collectée (443)', 'TVA déductible (445)', 'TVA nette due (4441)', 'IS estimé (27,5 %)', 'IUTS + TPA + SP', 'Situation fiscale',
    ]);
    const collected = byLabel(items, 'TVA collectée (443)');
    expect(collected.delta).toEqual({ text: `+20${N}% vs nov.`, tone: 'good' });
    expect(collected.note).toBe(`3${N}écritures · exercice 2026`);
    expect(byLabel(items, 'TVA déductible (445)').delta).toEqual({ text: `${M}25${N}% vs nov.`, tone: 'late' });
    // net: 1 200 000 − 300 000 against 1 000 000 − 400 000: +50 %, more to pay reads red
    expect(byLabel(items, 'TVA nette due (4441)').delta).toEqual({ text: `+50${N}% vs nov.`, tone: 'late' });
    // no history: no pill
    expect(byLabel(items, 'IS estimé (27,5 %)').delta).toBeUndefined();
    expect(byLabel(items, 'IUTS + TPA + SP').delta).toBeUndefined();
    expect(byLabel(items, 'Situation fiscale')).toMatchObject({ value: 'À jour', note: 'aucune échéance imminente', tone: 'good' });
  });

  it('a VAT credit is named so', () => {
    expect(taxStripItems({ ...base, netDue: -50_000 })[2]).toMatchObject({ label: 'Crédit de TVA', note: 'à reporter · exercice 2026' });
  });

  it('without VAT: the revenue with its change', () => {
    const items = taxStripItems({
      ...base, canInvoiceTVA: false, periodRevenue: 9_000_000,
      revenue: [{ date: '2026-11-02', amount: 2_000_000 }, { date: '2026-12-03', amount: 1_000_000 }],
    });
    expect(items[0]).toMatchObject({ label: 'CA HT (estimé)', note: 'crédits des comptes 7 · exercice 2026', delta: { text: `${M}50${N}% vs nov.`, tone: 'late' } });
  });

  it('the risk card: red for recent late ones, older unmarked ones counted apart, else the next one due', () => {
    const late = taxStripItems({ ...base, late: [dl('a', '2026-11-15', 'overdue')], olderUnmarked: [dl('b', '2026-03-31', 'overdue'), dl('c', '2026-04-15', 'overdue')] });
    expect(late[5]).toMatchObject({
      label: 'Échéances en retard', value: 1, unit: 'déclaration', tone: 'late',
      note: `risque de pénalité 25${N}% à 200${N}% · 2${N}anciennes non marquées`,
    });
    const next = taxStripItems({ ...base, pending: [dl('tva', '2026-12-15', 'pending', 'TVA CA3 — novembre 2026')] });
    expect(next[5]).toMatchObject({ label: 'Prochaine échéance', value: '15/12', note: 'TVA CA3 — novembre 2026' });
    expect(next[5].tone).toBeUndefined();
    const old = taxStripItems({ ...base, olderUnmarked: [dl('b', '2026-03-31', 'overdue')] });
    expect(old[5]).toMatchObject({ value: 'À jour', note: `1${N}ancienne échéance non marquée` });
    expect(old[5].tone).toBeUndefined();
  });
});

describe('postedAmounts', () => {
  it('reads the posted lines of some accounts, not the opening entry nor drafts', () => {
    const e = (id: string, date: string, posted: boolean, acct: string, c: number) =>
      ({ id, journal: 'OD', date, piece: id, label: id, posted, lines: [{ acct, d: 0, c }] });
    expect(postedAmounts([e('1', '2026-11-30', true, '4421', 50), e('2', '2026-11-30', false, '4421', 70), e('3', '2026-11-30', true, '601', 9)], ['4421']))
      .toEqual([{ date: '2026-11-30', amount: 50 }]);
  });
});
