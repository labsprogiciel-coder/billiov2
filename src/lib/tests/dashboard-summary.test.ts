import { describe, expect, it } from 'vitest';
import type { PeriodFigures } from '@/lib/dashboard-periods';
import {
  assistantComment, biggestPayment, cashComparison, figureCards, money, periodWords, periodYearBefore,
  quoteDaysLeft, shortDay, signedMoney, waitingItems,
} from '@/lib/dashboard-summary';
import type { Invoice } from '@/lib/schemas';

const today = '2026-12-07';
const NB = ' ';

const figures = (over: Partial<PeriodFigures> = {}): PeriodFigures => ({
  invoiced: 4_800_000, changePct: 12, outstanding: 2_300_000, overdueCount: 3, collected: 3_600_000, collectedPct: 75,
  avgDaysToPay: 27, settledCount: 14, overdueAmount: 900_000,
  previous: { invoiced: 4_285_715, avgDaysToPay: 31 }, collectedYearBefore: 3_200_000,
  ranges: { current: { start: '2026-12-01', end: today }, previous: { start: '2026-11-01', end: '2026-11-07' }, yearBefore: { start: '2025-12-01', end: '2025-12-07' } },
  ...over,
});

describe('amounts and dates', () => {
  it('writes short amounts with non-breaking spaces', () => {
    expect(money(400_000)).toBe(`0,4${NB}M`);
    expect(money(1_250_000)).toBe(`1,25${NB}M`);
    expect(money(12_340_000)).toBe(`12,3${NB}M`);
    expect(money(45_000)).toBe(`45\u00a0000${NB}F`);
    expect(signedMoney(-400_000)).toBe(`\u22120,4${NB}M`);
  });
  it('names days and periods', () => {
    expect(shortDay('2026-11-07', today)).toBe(`7${NB}nov.`);
    expect(shortDay('2025-12-07', today)).toBe(`7${NB}déc.${NB}2025`);
    expect([periodWords('month', today), periodWords('quarter', today), periodWords('year', today)]).toEqual(['en décembre', 'ce trimestre', 'en 2026']);
    expect([periodYearBefore('month', today), periodYearBefore('quarter', today), periodYearBefore('year', today)]).toEqual(['décembre 2025', `T4${NB}2025`, '2025']);
  });
});

describe('cashComparison', () => {
  it('compares with the same date one year before', () => {
    expect(cashComparison(figures(), 'month', today)).toEqual({ lead: `+0,4${NB}M sur décembre 2025`, rest: 'à la même date' });
    expect(cashComparison(figures({ collected: 3_200_000 }), 'month', today).lead).toBe('Autant qu’en décembre 2025');
    expect(cashComparison(figures({ collectedYearBefore: 0 }), 'year', today).lead).toBe('Rien encaissé en 2025');
  });
});

describe('assistantComment', () => {
  it('says where the lead comes from and who is late, skipping what has no data', () => {
    const c = assistantComment(figures(), 'month', today, {
      biggest: { client: 'SONABEL', amount: 1_250_000, date: '2026-12-07' },
      oldestLate: { client: 'Faso Négoce', daysLate: 31 },
    });
    expect(c.lead).toBe(`+0,4${NB}M sur décembre 2025`);
    expect(c.rest).toBe(`à la même date. L’avance vient surtout de SONABEL (1,25${NB}M encaissés le 7). Faso Négoce reste en retard de 31${NB}j.`);
    const bare = assistantComment(figures({ collected: 1_000_000 }), 'quarter', today, { biggest: { client: 'X', amount: 500_000, date: '2026-11-03' } });
    expect(bare.rest).toBe(`à la même date. Le plus gros encaissement vient de X (0,5${NB}M le 3${NB}nov.).`);
    expect(assistantComment(figures(), 'month', today, {}).rest).toBe('à la même date.');
  });
  it('picks the largest completed payment of the period', () => {
    const p = [
      { amount: 10, date: '2026-12-02', status: 'completed' }, { amount: 99, date: '2026-12-03', status: 'pending' },
      { amount: 50, date: '2026-11-30', status: 'completed' }, { amount: 30, date: '2026-12-05', status: 'completed' },
    ];
    expect(biggestPayment(p, { start: '2026-12-01', end: today })?.amount).toBe(30);
    expect(biggestPayment([], { start: '2026-12-01', end: today })).toBeNull();
  });
});

describe('figureCards', () => {
  it('gives each figure its pill and grey line', () => {
    const [inv, due, delay] = figureCards(figures(), 'month', today);
    expect(inv).toMatchObject({ label: 'Facturé en décembre', value: `4,8${NB}M`, unit: `F${NB}CFA`, pill: { text: `+12${NB}%`, tone: 'good' }, note: `vs 7${NB}nov.` });
    expect(due).toMatchObject({ label: 'Reste à encaisser', value: `2,3${NB}M`, pill: { text: '3 en retard', tone: 'late' }, note: `dont 0,9${NB}M en retard` });
    expect(delay).toMatchObject({ value: '27', unit: 'jours', pill: { text: `\u22124${NB}j`, tone: 'good' }, note: 'sur 14 factures soldées' });
  });
  it('says when there is nothing to compare', () => {
    const [inv, due, delay] = figureCards(figures({ previous: { invoiced: 0, avgDaysToPay: null }, overdueCount: 0, avgDaysToPay: null, settledCount: 0, outstanding: 45_000 }), 'month', today);
    expect(inv.pill).toBeUndefined();
    expect(inv.note).toBe(`rien au 7${NB}nov. pour comparer`);
    expect(due).toMatchObject({ value: '45\u00a0000', pill: { text: 'à jour', tone: 'good' }, note: 'aucune facture en retard' });
    expect(delay).toMatchObject({ value: '—', unit: undefined, pill: undefined, note: 'aucune facture soldée' });
  });
});

describe('waitingItems', () => {
  const inv = (id: string, client: string, amount: number, status: Invoice['status']) => ({ id, client, amount, status, number: undefined });
  const names: Record<string, string> = { FN: 'Faso Négoce', KB: 'KOSSI BTP', ME: 'Mercure', SO: 'SOFITEX', TA: 'Tanga' };
  const base = {
    today,
    clientName: (c: string) => names[c] ?? c,
    invoiceRef: (id: string) => `FAC-${id}`,
  };

  it('sorts late invoices, payments to check, drafts and expiring quotes', () => {
    const items = waitingItems({
      ...base,
      chase: [
        { invoice: { id: '31', client: 'FN' } as Invoice, balance: 500_000, daysLate: 31 },
        { invoice: { id: '49', client: 'KB' } as Invoice, balance: 200_000, daysLate: 6 },
      ],
      incoming: [
        { id: 'p1', invoiceId: '44', amount: 450_000, status: 'to_check', receivedAt: '2026-12-06T10:00:00Z' },
        { id: 'p2', invoiceId: '45', amount: 1, status: 'matched', receivedAt: '2026-12-06T10:00:00Z' },
      ],
      invoices: [inv('d1', 'ME', 600_000, 'draft'), inv('d2', 'SO', 500_000, 'draft'), inv('d3', 'SO', 0, 'draft'), inv('x', 'SO', 9, 'pending')],
      quotes: [
        { id: 'DEV-12', client: 'SO', amount: 2_400_000, status: 'sent', valid: '2026-12-10' },
        { id: 'DEV-13', client: 'SO', amount: 1, status: 'sent', valid: '2026-12-20' },
        { id: 'DEV-14', client: 'SO', amount: 1, status: 'accepted', valid: '2026-12-08' },
        { id: 'DEV-15', client: 'SO', amount: 1, status: 'sent', valid: '2026-12-06' },
        { id: 'DEV-16', client: 'TA', amount: 300_000, status: 'sent', valid: today },
      ],
    });
    expect(items.map(i => [i.tag, i.title, i.sub])).toEqual([
      ['Relancer', 'FAC-31 · Faso Négoce', `0,5${NB}M · en retard de 31${NB}j`],
      ['Relancer', 'FAC-49 · KOSSI BTP', `0,2${NB}M · en retard de 6${NB}j`],
      ['Rapprocher', `0,45${NB}M reçu en ligne`, `FAC-44 · 6${NB}déc.`],
      ['Envoyer', '2 brouillons prêts', `Mercure · SOFITEX · 1,1${NB}M`],
      ['Devis', 'DEV-16 · Tanga', `expire aujourd’hui · 0,3${NB}M`],
      ['Devis', 'DEV-12 · SOFITEX', `expire dans 3${NB}j · 2,4${NB}M`],
    ]);
    expect(items[0]).toMatchObject({ kind: 'remind', invoiceId: '31' });
    expect(items[3].invoiceId).toBeUndefined();
    expect(items[5]).toMatchObject({ kind: 'quote', quoteId: 'DEV-12' });
  });

  it('groups several payments to check, and opens a single draft directly', () => {
    const items = waitingItems({
      ...base, chase: [], quotes: [],
      incoming: [
        { id: 'p1', invoiceId: null, amount: 100_000, status: 'to_check', receivedAt: '2026-12-06T10:00:00Z' },
        { id: 'p2', invoiceId: null, amount: 50_000, status: 'to_check', receivedAt: '2026-12-05T10:00:00Z' },
      ],
      invoices: [inv('d1', 'ME', 600_000, 'draft')],
    });
    expect(items.map(i => [i.title, i.sub])).toEqual([
      ['2 paiements en ligne', `à vérifier · 0,15${NB}M`],
      ['1 brouillon prêt', `Mercure · 0,6${NB}M`],
    ]);
    expect(items[1].invoiceId).toBe('d1');
    expect(waitingItems({ ...base, chase: [], quotes: [], invoices: [], incoming: [] })).toEqual([]);
  });

  it('counts a quote’s days left within a week', () => {
    expect([quoteDaysLeft('2026-12-07', today), quoteDaysLeft('2026-12-14', today), quoteDaysLeft('2026-12-15', today), quoteDaysLeft('2026-12-06', today)]).toEqual([0, 7, null, null]);
  });
});
