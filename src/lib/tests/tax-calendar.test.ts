// The fiscal calendar of the Fiscalité page and of the top bar's badge (lot 4).
import { describe, expect, it } from 'vitest';
import type { JournalEntry } from '@/lib/accounting-data';
import {
  buildTaxLines, deadlineDetail, deadlineStatus, deadlinesFor, declaredSub, declaredText, dueCountdown, monthlyVat,
  lateSplit, orgRegimeToMeta, taxCalendar, taxMenuHint, toDeclare, vatNet, type Deadline,
} from '@/lib/tax-calendar';

const N = ' ';
const RNI = { regime: 'RNI' as const, canInvoiceTVA: true, declarations: 'monthly' as const };
const entry = (id: string, journal: string, date: string, lines: [string, number, number][], posted = true): JournalEntry =>
  ({ id, journal, date, piece: `${journal}-${id}`, label: id, posted, lines: lines.map(([acct, d, c]) => ({ acct, d, c })) });
const dl = (key: string, date: string, status: Deadline['status'], short = key): Deadline =>
  ({ key, label: key, short, date, amount: 0, category: 'Annuelle', status });

describe('regime', () => {
  it('RNI declares VAT monthly, RSI quarterly, the others not', () => {
    expect(orgRegimeToMeta('RNI').meta).toMatchObject({ canInvoiceTVA: true, declarations: 'monthly' });
    expect(orgRegimeToMeta('RSI').meta).toMatchObject({ canInvoiceTVA: false, declarations: 'quarterly' });
    expect(orgRegimeToMeta('CME').regime).toBe('CME-declaratif');
    expect(orgRegimeToMeta('').meta.label).toBe('RND');
  });
});

describe('VAT of a month', () => {
  const entries = [
    entry('1', 'VE', '2026-11-04', [['411', 2_360_000, 0], ['701', 0, 2_000_000], ['443', 0, 360_000]]),
    entry('2', 'AC', '2026-11-10', [['601', 500_000, 0], ['445', 90_000, 0], ['401', 0, 590_000]]),
    entry('3', 'BQ', '2026-11-20', [['4449', 30_000, 0], ['411', 0, 30_000]]),
    entry('4', 'VE', '2026-11-25', [['443', 0, 99_000]], false), // draft: left out
  ];
  it('collectée − déductible − retenue, posted entries only', () => {
    const v = monthlyVat(buildTaxLines(entries), entries, 2026)[10];
    expect(v).toEqual({ collected: 360_000, deductible: 90_000, withheld: 30_000 });
    expect(vatNet(v)).toBe(240_000);
  });
  it('the grey line shows the computation', () => {
    expect(deadlineDetail({ category: 'Mensuelle TVA', vat: { collected: 2_100_000, deductible: 855_000, withheld: 0 } }))
      .toBe(`collectée 2${N}100${N}000 − déductible 855${N}000`);
    expect(deadlineDetail({ category: 'Mensuelle TVA', vat: { collected: 10, deductible: 2, withheld: 3 } })).toBe('collectée 10 − déductible 2 − retenue 3');
    expect(deadlineDetail({ category: 'Annuelle' })).toBe('Annuelle');
  });
});

describe('deadlines', () => {
  it('a monthly VAT return falls due on the 15th of the next month, December in January', () => {
    const list = deadlinesFor(2026, { ...RNI, vat: Array.from({ length: 12 }, () => ({ collected: 100, deductible: 40, withheld: 0 })) });
    const nov = list.find(d => d.key === 'tva-2026-11')!;
    expect(nov).toMatchObject({ label: 'TVA CA3 — novembre 2026', short: 'TVA novembre', date: '2026-12-15', amount: 60 });
    expect(list.find(d => d.key === 'tva-2026-12')!.date).toBe('2027-01-15');
    expect(new Set(list.map(d => d.key)).size).toBe(list.length);
  });
  it('a VAT credit is not an amount due', () => {
    const list = deadlinesFor(2026, { ...RNI, vat: Array.from({ length: 12 }, () => ({ collected: 0, deductible: 40, withheld: 0 })) });
    expect(list.find(d => d.key === 'tva-2026-03')!.amount).toBe(0);
  });
  it('RSI declares IUTS quarterly and no VAT', () => {
    const keys = deadlinesFor(2026, { regime: 'RSI', canInvoiceTVA: false, declarations: 'quarterly' }).map(d => d.key);
    expect(keys).toContain('iuts-2026-T4');
    expect(keys.some(k => k.startsWith('tva-'))).toBe(false);
  });
  it('status: late, due within 45 days, later, declared', () => {
    expect(deadlineStatus('2026-11-15', '2026-12-07')).toBe('overdue');
    expect(deadlineStatus('2026-12-15', '2026-12-07')).toBe('pending');
    expect(deadlineStatus('2027-01-21', '2026-12-07')).toBe('pending');
    expect(deadlineStatus('2027-01-22', '2026-12-07')).toBe('upcoming');
    expect(deadlineStatus('2026-11-15', '2026-12-07', true)).toBe('declared');
  });
  it('the calendar keeps last year’s deadlines due this year, by date, with the marks applied', () => {
    const cal = taxCalendar({ year: 2026, today: '2026-12-07', current: RNI, previous: RNI, declared: { 'tva-2026-10': { on: '2026-11-14', amount: 980_000 } } });
    expect(cal.find(d => d.key === 'tva-2025-12')?.date).toBe('2026-01-15');
    expect(cal.some(d => d.key === 'tva-2025-11')).toBe(false);
    expect(cal.find(d => d.key === 'tva-2026-10')!.status).toBe('declared');
    expect(cal.find(d => d.key === 'tva-2026-11')!.status).toBe('pending');
    expect(cal.map(d => d.date)).toEqual([...cal.map(d => d.date)].sort());
  });
});

describe('what waits', () => {
  const list = [dl('b', '2026-12-15', 'pending'), dl('up', '2027-03-31', 'upcoming'), dl('late2', '2026-11-15', 'overdue'), dl('late1', '2026-10-20', 'overdue'), dl('done', '2026-11-15', 'declared')];
  it('late first (oldest first), then due soon; the others are left out', () => {
    expect(toDeclare(list).map(d => d.key)).toEqual(['late1', 'late2', 'b']);
  });
  it('J-n, today, or the delay', () => {
    expect(dueCountdown('2026-12-15', '2026-12-07')).toBe('J-8');
    expect(dueCountdown('2026-12-07', '2026-12-07')).toBe('aujourd’hui');
    expect(dueCountdown('2026-11-15', '2026-12-07')).toBe(`retard 22${N}j`);
  });
  it('the green line once marked', () => {
    expect(declaredText({ label: 'TVA CA3 — octobre 2026', amount: 980_000 }, '2026-11-14'))
      .toBe(`TVA CA3 — octobre 2026 déclarée le 14/11 · 980${N}000${N}F${N}CFA`);
    expect(declaredSub(8)).toBe(`Passe dans «${N}Déjà déclarées${N}» dans 8${N}s`);
  });
  it('the menu hint names the first one', () => {
    const soon = [dl('tva', '2026-12-15', 'pending', 'TVA novembre')];
    expect(taxMenuHint(soon, '2026-12-07')).toEqual({ text: 'TVA novembre à déclarer · J-8', late: false });
    expect(taxMenuHint([...soon, dl('pat', '2026-10-30', 'overdue', 'Patente 2026')], '2026-12-07'))
      .toEqual({ text: 'Patente 2026 en retard · +1', late: true });
    expect(taxMenuHint([dl('x', '2027-05-01', 'upcoming')], '2026-12-07')).toBeNull();
  });

  it('an unmarked deadline more than 45 days past is « non marquée », not late (the marks are this browser’s)', () => {
    const list = [
      dl('tvm', '2026-03-31', 'overdue', 'TVM 2026'),
      dl('oct', '2026-10-23', 'overdue', 'TVA septembre'),   // 45 days before 07/12: still late
      dl('nov', '2026-11-15', 'overdue', 'TVA octobre'),
      dl('dec', '2026-12-15', 'pending', 'TVA novembre'),
    ];
    const { late, older } = lateSplit(list, '2026-12-07');
    expect(late.map(d => d.key)).toEqual(['oct', 'nov']);
    expect(older.map(d => d.key)).toEqual(['tvm']);
    expect(taxMenuHint(list, '2026-12-07')).toEqual({ text: 'TVA septembre en retard · +2', late: true });
    expect(taxMenuHint([list[0], list[3]], '2026-12-07')).toEqual({ text: 'TVA novembre à déclarer · J-8', late: false });
  });
});
