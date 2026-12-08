// The top bar's pills and menu hints (lot 4).
import { describe, expect, it } from 'vitest';
import type { Deadline } from '@/lib/tax-calendar';
import { accountingBadges, monthToClose, ROUTES, salesBadges } from '@/lib/menu-badges';

const N = ' ';
const TODAY = '2026-12-07';
const dl = (key: string, short: string, date: string, status: Deadline['status']): Deadline =>
  ({ key, label: key, short, date, amount: 0, category: 'x', status });

describe('Comptabilité', () => {
  it('counts what waits, orange while nothing is late, with each page’s hint', () => {
    const { badge, hints } = accountingBadges({
      today: TODAY,
      drafts: 3,
      deadlines: [dl('tva', 'TVA novembre', '2026-12-15', 'pending'), dl('later', 'IS', '2027-02-28', 'upcoming'), dl('done', 'x', '2026-11-15', 'declared')],
      vault: { toCheck: 5, unlinked: 2 },
      monthToClose: 11,
    });
    expect(badge).toEqual({ count: 3 + 1 + 7 + 1, tone: 'wait', label: `12${N}éléments en attente` });
    expect(hints[ROUTES.journals]).toEqual({ text: `3${N}brouillons à comptabiliser`, tone: 'wait' });
    expect(hints[ROUTES.tax]).toEqual({ text: 'TVA novembre à déclarer · J-8', tone: 'wait' });
    expect(hints[ROUTES.vault]).toEqual({ text: `5${N}à vérifier · 2${N}non rattachés`, tone: 'wait' });
    expect(hints[ROUTES.closing]).toEqual({ text: 'novembre à clôturer', tone: 'wait' });
  });

  it('red once a tax return is late', () => {
    const { badge, hints } = accountingBadges({ today: TODAY, deadlines: [dl('pat', 'Patente 2026', '2026-10-30', 'overdue')] });
    expect(badge).toMatchObject({ count: 1, tone: 'late', label: `1${N}élément en attente, dont 1 en retard` });
    expect(hints[ROUTES.tax]).toEqual({ text: 'Patente 2026 en retard', tone: 'late' });
  });

  it('an unmarked deadline more than 45 days past neither counts nor turns the pill red', () => {
    const { badge, hints } = accountingBadges({
      today: TODAY,
      deadlines: [
        dl('tvm', 'TVM 2026', '2026-03-31', 'overdue'),
        dl('iuts-01', 'IUTS janvier', '2026-02-15', 'overdue'),
        dl('tva', 'TVA novembre', '2026-12-15', 'pending'),
      ],
    });
    expect(badge).toEqual({ count: 1, tone: 'wait', label: `1${N}élément en attente` });
    expect(hints[ROUTES.tax]).toEqual({ text: 'TVA novembre à déclarer · J-8', tone: 'wait' });
  });

  it('a part that could not be read is left out; nothing waiting, no pill and usual hints', () => {
    const { badge, hints } = accountingBadges({ today: TODAY, drafts: null, deadlines: null, vault: null, monthToClose: null });
    expect(badge).toBeNull();
    expect(hints).toEqual({});
    expect(accountingBadges({ today: TODAY, drafts: 1, vault: { toCheck: 0, unlinked: 1 } }).hints).toEqual({
      [ROUTES.journals]: { text: `1${N}brouillon à comptabiliser`, tone: 'wait' },
      [ROUTES.vault]: { text: `1${N}non rattaché`, tone: 'wait' },
    });
  });

  it('the month to close: the one just ended, while its period is open', () => {
    const p = (year: number, month: number, status: 'open' | 'closed') => ({ year, month, status });
    expect(monthToClose([p(2026, 11, 'open'), p(2026, 12, 'open')], TODAY)).toBe(11);
    expect(monthToClose([p(2026, 11, 'closed')], TODAY)).toBeNull();
    expect(monthToClose([], TODAY)).toBeNull();
    expect(monthToClose([p(2025, 12, 'open')], '2026-01-10')).toBe(12);
  });
});

describe('Facturation', () => {
  it('red pill with the late invoices; hints for Factures and Devis', () => {
    const { badge, hints } = salesBadges({ overdue: { count: 4, amount: 2_350_000 }, quotesWaiting: 3 });
    expect(badge).toEqual({ count: 4, tone: 'late', label: `4${N}factures en retard` });
    expect(hints[ROUTES.invoices]).toEqual({ text: `4${N}en retard · 2${N}350${N}000${N}F${N}CFA`, tone: 'late' });
    expect(hints[ROUTES.quotes]).toEqual({ text: `3${N}sans réponse`, tone: 'wait' });
  });
  it('nothing late, no pill', () => {
    expect(salesBadges({ overdue: { count: 0, amount: 0 }, quotesWaiting: 0 })).toEqual({ badge: null, hints: {} });
  });
});
