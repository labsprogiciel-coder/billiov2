// Paiements, lot 2: the four figures with their context, the « À encaisser »
// order, the method chips and groups, and the green line after « Rapprocher ».
import { describe, expect, it } from 'vitest';
import {
  collectSub, collectSummary, collectWhen, compact, methodFilters, monthName, paymentsStrip, paymentsSummary,
  plural, reconcileConfirmSub, reconcileConfirmText, toCollect, withHeld, PAID_OFF_SUB,
} from '@/lib/payments-page';
import { fcfa } from '@/lib/payment-flow';
import type { Invoice, Payment } from '@/lib/schemas';

const NB = '\u00a0';
const inv = (id: string, over: Partial<Invoice> = {}): Invoice =>
  ({ id, subject: '', client: 'C1', issued: '2026-11-01', due: '2026-12-20', amount: 100_000, status: 'pending', discountPct: 0, ...over } as Invoice);
const pay = (id: string, over: Partial<Payment> = {}): Payment =>
  ({ id, date: '2026-12-03', client: 'C1', inv: 'X', method: 'momo', ref: '', amount: 10_000, status: 'completed', source: 'manual', ...over } as Payment);

const TODAY = '2026-12-07';

describe('helpers', () => {
  it('writes amounts in millions with the unit on the same line, and French plurals', () => {
    expect(compact(3_600_000)).toBe(`3,6${NB}M`);
    expect(plural(0, 'paiement', 'paiements')).toBe(`0${NB}paiement`);
    expect(plural(23, 'paiement', 'paiements')).toBe(`23${NB}paiements`);
    expect(monthName('2026-12-07')).toBe('décembre');
  });
});

describe('toCollect', () => {
  const invoices = [
    inv('soon', { due: '2026-12-13' }),
    inv('later', { due: '2027-01-10' }),
    inv('late6', { due: '2026-12-01', status: 'overdue' }),
    inv('late34', { due: '2026-11-03', status: 'overdue' }),
    // Pending but past its due date counts as late
    inv('pastdue', { due: '2026-12-05' }),
    inv('paid', { status: 'paid' }),
    inv('draft', { status: 'draft' }),
    inv('settled', { amount: 50_000 }),
  ];
  const payments = [pay('p1', { inv: 'settled', amount: 50_000 }), pay('p2', { inv: 'soon', amount: 40_000 })];

  it('lists open invoices with a balance, most late first then by due date', () => {
    const list = toCollect(invoices, payments, [], TODAY);
    expect(list.map(it => it.invoice.id)).toEqual(['late34', 'late6', 'pastdue', 'soon', 'later']);
    expect(list[0]).toMatchObject({ late: true, daysLate: 34, balance: 100_000 });
    expect(list.find(it => it.invoice.id === 'soon')).toMatchObject({ late: false, balance: 60_000, paid: 40_000 });
  });

  it('counts an invoice marked late before its due date as one day late, never a bare « en retard »', () => {
    const [it0] = toCollect([inv('early', { due: '2026-12-15', status: 'overdue' })], [], [], TODAY);
    expect(it0).toMatchObject({ late: true, daysLate: 1 });
    expect(collectWhen(it0, d => d)).toBe(`en retard de 1${NB}j`);
  });

  it('says where a paid-off row goes, as on the board', () => {
    expect(PAID_OFF_SUB).toBe(`Rejoint le tableau des paiements dans 8${NB}s`);
  });

  it('takes credit notes off the balance', () => {
    const list = toCollect([inv('a')], [], [{ invoiceId: 'a', amount: 30_000 }], TODAY);
    expect(list[0].balance).toBe(70_000);
  });

  it('says when, and what is left to pay (as on the board: « reste 800 000 F CFA »)', () => {
    const [late, , , soon] = toCollect(invoices, payments, [], TODAY);
    expect(collectWhen(late, d => d)).toBe(`en retard de 34${NB}j`);
    expect(collectWhen(soon, () => '13 déc.')).toBe('échéance le 13 déc.');
    expect(collectSub(late)).toBe(`reste ${fcfa(100_000)}`);
    // Partly paid: the balance, not the invoice total
    expect(collectSub(soon)).toBe(`reste ${fcfa(60_000)}`);
    expect(collectSummary(toCollect(invoices, payments, [], TODAY))).toMatch(/^5\u00a0factures · /);
  });

  it('puts a held row back in its place once it left the list', () => {
    const list = toCollect(invoices, payments, [], TODAY);
    const late6 = list[1];
    const without = list.filter(it => it !== late6);
    expect(withHeld(without, new Map([[late6.invoice.id, late6]])).map(it => it.invoice.id)).toEqual(list.map(it => it.invoice.id));
    // Still listed (partly paid): not twice
    expect(withHeld(list, new Map([[late6.invoice.id, late6]]))).toHaveLength(list.length);
  });
});

describe('paymentsStrip', () => {
  const invoices = [
    inv('late', { due: '2026-11-01', status: 'overdue', amount: 2_100_000 }),
    inv('open', { amount: 900_000 }),
    // Settled this month after 30 days, in the 6 months before after 20 and 24
    inv('now', { status: 'paid', issued: '2026-11-03' }),
    inv('old1', { status: 'paid', issued: '2026-08-01' }),
    inv('old2', { status: 'paid', issued: '2026-09-01' }),
  ];
  const payments = [
    pay('a', { inv: 'now', date: '2026-12-03', amount: 3_000_000 }),
    pay('b', { inv: 'old1', date: '2026-08-21', amount: 500_000, reconciledAt: '2026-08-22T00:00:00Z' }),
    pay('c', { inv: 'old2', date: '2026-09-25', amount: 400_000, reconciledAt: '2026-09-26T00:00:00Z' }),
    // November to the same date counts, after it does not
    pay('d', { date: '2026-11-05', amount: 2_000_000, reconciledAt: '2026-11-06T00:00:00Z' }),
    pay('e', { date: '2026-11-20', amount: 9_000_000, reconciledAt: '2026-11-21T00:00:00Z' }),
    pay('f', { date: '2026-12-04', amount: 1_000_000, status: 'pending' }),
  ];
  const [got, open, delay, toMatch] = paymentsStrip(invoices, payments, [], TODAY);

  it('« Encaissé en décembre » against November to the same date, with the count', () => {
    expect(got.label).toBe('Encaissé en décembre');
    expect(got.value).toBe(`3${NB}M`);
    expect(got.delta).toEqual({ text: `+50${NB}%`, tone: 'good' });
    expect(got.note).toBe(`vs novembre 2${NB}M · 1${NB}paiement`);
  });

  it('« À encaisser » with the late part in a red pill', () => {
    expect(open.value).toBe(`3${NB}M`);
    expect(open.delta).toEqual({ text: `2,1${NB}M en retard`, tone: 'late' });
    expect(open.note).toBe(`2${NB}factures ouvertes · 1 en retard`);
  });

  it('« Délai moyen » against the 6 months before', () => {
    expect(delay.value).toBe('30');
    expect(delay.delta).toEqual({ text: `+8${NB}j`, tone: 'late' });
    expect(delay.note).toBe(`vs moyenne des 6 derniers mois (22${NB}j)`);
  });

  it('« À rapprocher » counts completed payments not ticked', () => {
    expect(toMatch.value).toBe('1');
    expect(toMatch.unit).toBe('paiement');
    expect(toMatch.note).toBe(`3${NB}M F CFA absents du relevé`);
  });

  it('keeps context when there is nothing', () => {
    const [g, o, d, m] = paymentsStrip([], [], [], TODAY);
    expect(g.delta).toBeUndefined();
    expect(g.note).toBe(`rien en novembre · 0${NB}paiement`);
    expect(o.delta).toEqual({ text: 'rien en retard', tone: 'good' });
    expect(o.note).toBe('rien à encaisser');
    expect(d.value).toBe('—');
    expect(d.note).toBe('aucune facture réglée en décembre');
    expect(m.note).toBe('tout est rapproché');
  });
});

describe('payments table', () => {
  it('has one chip per method, cash and cheques together, PI-SPI only when used', () => {
    expect(methodFilters([pay('a')]).map(f => f.label)).toEqual(['Mobile Money', 'Virement', 'Espèces et chèques']);
    const f = methodFilters([pay('a', { method: 'pispi' })]);
    expect(f.map(x => x.key)).toContain('pispi');
    const cc = f.find(x => x.key === 'cash_cheque')!;
    expect(cc.match(pay('x', { method: 'cheque' }))).toBe(true);
    expect(cc.match(pay('x', { method: 'cash' }))).toBe(true);
    expect(cc.match(pay('x', { method: 'wire' }))).toBe(false);
  });

  it('sums a group, and words the green line', () => {
    expect(paymentsSummary([pay('a', { amount: 1_000_000 }), pay('b', { amount: 900_000 })])).toBe(`2${NB}paiements · 1\u00a0900\u00a0000${NB}F${NB}CFA`);
    expect(reconcileConfirmText(true)).toBe('Rapproché avec le relevé');
    expect(reconcileConfirmText(false)).toBe('Remis à rapprocher');
    expect(reconcileConfirmSub(pay('a', { amount: 1_250_000 }), 'SONABEL', 'FAC-0131')).toBe(`1\u00a0250\u00a0000${NB}F${NB}CFA · SONABEL · FAC-0131`);
  });
});
