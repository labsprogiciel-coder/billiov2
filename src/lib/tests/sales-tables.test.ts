import { describe, expect, it } from 'vitest';
import type { Invoice, Payment, Quote } from '@/lib/schemas';
import {
  docUrgency, dueHint, invoiceFigures, invoiceListStatus, invoiceMonthFigures, invoiceRowStatus, invoiceRows, invoiceStripItems,
  paidShareLabel, quoteFigures, salesTabRedirect, urgencyOrder, urgencySummary,
} from '@/lib/sales-tables';

const inv = (id: string, status: Invoice['status'], amount: number, due = '2026-11-30'): Invoice =>
  ({ id, subject: 'Travaux', client: 'c1', issued: '2026-11-01', due, amount, status, discountPct: 0 });
const pay = (inv: string, amount: number, method: Payment['method'] = 'momo', status: Payment['status'] = 'completed'): Payment =>
  ({ id: `P-${inv}-${amount}`, date: '2026-11-10', client: 'c1', inv, method, ref: '', amount, status, source: 'manual' });
const quote = (id: string, status: Quote['status'], amount: number, issued = '2026-11-01'): Quote =>
  ({ id, subject: 'Devis', client: 'c1', issued, valid: '2026-12-01', expSoon: false, amount, status });

describe('invoiceRows', () => {
  it('works out what is left to collect', () => {
    const rows = invoiceRows(
      [inv('a', 'pending', 100_000), inv('b', 'paid', 50_000), inv('d', 'draft', 30_000)],
      [pay('a', 40_000), pay('a', 10_000, 'cash', 'pending')],
      [{ invoiceId: 'a', amount: 5_000 }],
    );
    expect(rows.map(r => [r.id, r.paid, r.balance])).toEqual([['a', 40_000, 55_000], ['b', 0, 0], ['d', 0, 0]]);
  });
  it('counts an overpayment only up to the amount', () => {
    const [row] = invoiceRows([inv('a', 'overdue', 100_000)], [pay('a', 150_000)], []);
    expect([row.paid, row.balance]).toEqual([100_000, 0]);
  });
});

describe('invoiceRowStatus', () => {
  const today = '2026-11-14';
  it('shows partly paid and due today', () => {
    expect(invoiceRowStatus({ status: 'pending', due: '2026-11-30', paid: 10, balance: 90 }, today).label).toBe('Partiellement payée');
    expect(invoiceRowStatus({ status: 'pending', due: today, paid: 0, balance: 100 }, today).label).toBe('Échéance aujourd’hui');
    expect(invoiceRowStatus({ status: 'pending', due: '2026-11-30', paid: 0, balance: 100 }, today)).toEqual({ label: 'En attente', tone: 'partial' });
    // Late but nothing left to pay: settled
    expect(invoiceRowStatus({ status: 'overdue', due: '2026-11-01', paid: 100, balance: 0 }, today)).toEqual({ label: 'Payée', tone: 'paid' });
    expect(invoiceListStatus({ status: 'overdue', due: '2026-11-01', paid: 100, balance: 0 }, today)).toEqual({ label: 'Payée', tone: 'paid' });
  });
  it('keeps late invoices red, even when partly paid', () => {
    expect(invoiceRowStatus({ status: 'overdue', due: '2026-11-01', paid: 10, balance: 90 }, today).tone).toBe('late');
    expect(invoiceRowStatus({ status: 'overdue', due: '2026-11-01', paid: 0, balance: 100 }, today).label).toBe('En retard');
  });
  it('labels drafts and paid invoices', () => {
    expect(invoiceRowStatus({ status: 'draft', due: today, paid: 0, balance: 0 }, today).label).toBe('Brouillon');
    expect(invoiceRowStatus({ status: 'paid', due: today, paid: 0, balance: 0 }, today).label).toBe('Payée');
  });
});

describe('invoiceFigures', () => {
  it('splits issued invoices into waiting, late and collected', () => {
    const rows = invoiceRows(
      [inv('a', 'pending', 100_000), inv('b', 'overdue', 80_000), inv('c', 'paid', 50_000), inv('d', 'draft', 999)],
      [pay('a', 30_000), pay('b', 20_000)],
      [],
    );
    const f = invoiceFigures(rows);
    expect(f.invoiced).toEqual({ amount: 230_000, count: 3 });
    expect(f.waiting).toEqual({ amount: 70_000, count: 1 });
    expect(f.late).toEqual({ amount: 60_000, count: 1 });
    expect(f.collected).toEqual({ amount: 100_000, count: 3 });
  });
});

describe('quoteFigures', () => {
  it('counts answers and the last 90 days', () => {
    const f = quoteFigures([
      quote('q1', 'sent', 100), quote('q2', 'accepted', 200), quote('q3', 'invoiced', 300),
      quote('q4', 'declined', 400), quote('q5', 'draft', 500), quote('q6', 'sent', 600, '2026-01-10'),
    ], '2026-11-14');
    expect(f.waiting).toEqual({ amount: 700, count: 2 });
    expect(f.accepted).toEqual({ amount: 200, count: 1 });
    expect(f.rate).toEqual({ won: 2, decided: 3, percent: 67 });
    expect(f.quoted90).toEqual({ amount: 1_000, count: 4 });
  });
  it('has no rate before any answer', () => {
    expect(quoteFigures([quote('q1', 'sent', 1)]).rate.percent).toBe(0);
  });
});

describe('salesTabRedirect', () => {
  it('sends old ?tab= links to their own page', () => {
    expect(salesTabRedirect('quotes')).toBe('/quotes');
    expect(salesTabRedirect('payments')).toBe('/payments');
    expect(salesTabRedirect(null)).toBeNull();
    expect(salesTabRedirect('invoices')).toBeNull();
  });
});

describe('owner filter', () => {
  it('lists each owner once, departed members by name, unowned last', async () => {
    const { ownerKey, ownerOptions } = await import('@/lib/sales-tables');
    const rows = [
      { ownerId: 'u2', ownerName: 'Paul' }, { ownerId: 'u1', ownerName: 'Awa' }, { ownerId: 'u2', ownerName: 'Paul' },
      {}, { ownerName: 'Issa' },
    ];
    expect(ownerOptions(rows)).toEqual([
      { key: 'id:u1', label: 'Awa' }, { key: 'name:Issa', label: 'Issa' }, { key: 'id:u2', label: 'Paul' },
      { key: 'none', label: 'Sans responsable' },
    ]);
    expect(ownerKey({ ownerName: 'Issa' })).toBe('name:Issa');
  });
});

describe('Factures, l’urgent en haut (lot 2)', () => {
  const today = '2026-12-07';
  const row = (id: string, status: Invoice['status'], due: string, balance = 100, paid = 0) =>
    ({ ...inv(id, status, 100, due), paid, balance, kind: 'invoice' as const });

  it('sorts each row into its urgency group', () => {
    expect(docUrgency(row('a', 'overdue', '2026-11-03'), today)).toBe('late');
    expect(docUrgency(row('b', 'pending', '2026-12-14'), today)).toBe('soon');
    expect(docUrgency(row('c', 'pending', '2026-12-15'), today)).toBe('waiting');
    expect(docUrgency(row('d', 'draft', '2026-12-15', 0), today)).toBe('draft');
    expect(docUrgency(row('e', 'paid', '2026-12-15', 0), today)).toBe('done');
    // Covered by credit notes: nothing left to collect
    expect(docUrgency(row('f', 'overdue', '2026-11-03', 0), today)).toBe('done');
  });

  it('puts the oldest late invoice first, then the soonest due', () => {
    const rows = [row('w', 'pending', '2027-01-05'), row('s2', 'pending', '2026-12-13'), row('l1', 'overdue', '2026-12-01'),
      row('s1', 'pending', '2026-12-08'), row('l2', 'overdue', '2026-11-03')];
    expect(urgencyOrder(rows, today).map(r => (r.kind === 'invoice' ? r.id : ''))).toEqual(['l2', 'l1', 's1', 's2', 'w']);
  });

  it('says when an invoice is due, and how much of it is paid', () => {
    expect(dueHint('2026-11-03', today)).toEqual({ text: 'il y a 34 j', late: true });
    expect(dueHint('2026-12-11', today)).toEqual({ text: 'dans 4 j', late: false });
    expect(dueHint(today, today).text).toBe('aujourd’hui');
    expect(paidShareLabel({ amount: 1_200_000, paid: 750_000, balance: 450_000 })).toBe('63 % payé');
    expect(paidShareLabel({ amount: 1000, paid: 999, balance: 1 })).toBe('99 % payé');
    expect(paidShareLabel({ amount: 1000, paid: 0, balance: 1000 })).toBeNull();
    expect(invoiceListStatus({ status: 'overdue', due: '2026-11-01', paid: 10, balance: 90 }, today).label).toBe('En retard');
  });

  it('sums up each group in one line', () => {
    expect(urgencySummary('late', [row('a', 'overdue', '2026-11-03', 1_000_000), row('b', 'overdue', '2026-11-04', 450_000)]))
      .toBe('2 factures · 1 450 000 F CFA');
    expect(urgencySummary('waiting', [row('a', 'pending', '2027-01-05')])).toBe('1 facture');
  });

  it('compares this month with the same date last month', () => {
    const rows = invoiceRows([
      { ...inv('n1', 'pending', 3_000_000, '2027-01-05'), issued: '2026-12-02' },
      { ...inv('n2', 'pending', 1_850_000, '2026-12-12'), issued: '2026-12-05' },
      { ...inv('o1', 'overdue', 4_330_000, '2026-11-25'), issued: '2026-11-03' },
      { ...inv('o2', 'paid', 900_000, '2026-11-30'), issued: '2026-11-20' }, // after 7 nov: not compared
      { ...inv('l', 'overdue', 800_000, '2026-11-03'), issued: '2026-10-04', client: 'KAB' },
    ], [{ ...pay('o1', 1_000_000), date: '2026-12-03' }, { ...pay('o2', 900_000), date: '2026-11-05' }], []);
    const f = invoiceMonthFigures(rows, [{ ...pay('o1', 1_000_000), date: '2026-12-03' }, { ...pay('o2', 900_000), date: '2026-11-05' }], today);
    expect(f.previousMonth).toBe('novembre');
    expect(f.invoiced).toEqual({ amount: 4_850_000, count: 2, previous: 4_330_000, changePct: 12 });
    expect(f.collected).toMatchObject({ amount: 1_000_000, previous: 900_000, changePct: 11, sharePct: 21 });
    // Late invoices included: the card matches the footer's « Reste dû »
    expect(f.toCollect).toEqual({ amount: 8_980_000, count: 4, soon: 1_850_000 });
    expect(f.late).toEqual({ amount: 4_130_000, count: 2, oldest: { days: 34, client: 'KAB' } });

    const items = invoiceStripItems(f, id => (id === 'KAB' ? 'Ets Kaboré' : id));
    expect(items.map(i => i.label)).toEqual(['Facturé ce mois', 'Encaissé ce mois', 'À encaisser', 'En retard']);
    expect(items[0]).toMatchObject({ value: '4,9 M', delta: { text: '+12 %', tone: 'good' }, note: 'vs 4,3 M en novembre · 2 factures' });
    expect(items[1].note).toBe('vs novembre · 21 % du facturé');
    expect(items[2].note).toBe('4 factures · 1,9 M sous 7 j');
    expect(items[3]).toMatchObject({ delta: { text: '2 factures', tone: 'late' }, note: 'la plus ancienne : 34 j (Ets Kaboré)' });

    // More collected than invoiced (older invoices paid): no share above 100 %, as on the dashboard
    const more = invoiceMonthFigures(rows, [{ ...pay('o1', 9_000_000), date: '2026-12-03' }], today);
    expect(more.collected.sharePct).toBeNull();
    expect(invoiceStripItems(more, String)[1].note).toBe('rien en novembre');
  });
});
