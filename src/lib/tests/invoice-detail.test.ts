import { describe, expect, it } from 'vitest';
import { fmt } from '@/data';
import { clientCardFigures, dueNote, invoiceTermDays, invoiceTodo, shortDate, termDays } from '@/lib/invoice-detail';
import type { Invoice, Payment } from '@/lib/schemas';

// The invoice page's right rail: « À faire », the grey line under « Reste dû »,
// and the client card's context lines.

// U+00A0 before units; number groups are whatever fmt writes
const NB = ' ';
const TODAY = '2026-12-07';

const inv = (over: Partial<Invoice>): Invoice => ({
  id: 'INV-1', client: 'C-01', subject: 'Travaux', issued: '2026-10-26', due: '2026-11-25',
  amount: 1_200_000, status: 'overdue', ...over,
} as Invoice);
const pill = (t: ReturnType<typeof invoiceTodo>) => (t && 'pill' in t ? t.pill : undefined);
const pay = (inv: string, amount: number, date: string): Payment =>
  ({ id: `P-${inv}-${date}`, inv, client: 'C-01', amount, date, method: 'momo', ref: '', source: 'manual', status: 'completed' } as Payment);

describe('shortDate', () => {
  it('writes day and short month, the year only for another year', () => {
    expect(shortDate('2026-11-25', TODAY)).toBe('25 nov.');
    expect(shortDate('2025-11-25', TODAY)).toBe('25 nov. 2025');
  });
});

describe('invoiceTodo', () => {
  it('says how late an overdue invoice is and what is left', () => {
    expect(invoiceTodo(inv({}), 450_000, TODAY)).toEqual({
      kind: 'late', pill: `En retard de 12${NB}j`, line: `Échue le 25 nov. · reste ${fmt(450000)}${NB}F${NB}CFA`,
    });
  });

  it('counts down to the due date of a pending invoice', () => {
    expect(invoiceTodo(inv({ status: 'pending', due: '2026-12-12' }), 300_000, TODAY)).toEqual({
      kind: 'due', pill: `Échéance dans 5${NB}j`, line: `Échéance le 12 déc. · reste ${fmt(300000)}${NB}F${NB}CFA`,
    });
    expect(pill(invoiceTodo(inv({ status: 'pending', due: TODAY }), 1, TODAY))).toBe('Échue aujourd’hui');
    expect(pill(invoiceTodo(inv({ status: 'pending', due: '2026-12-08' }), 1, TODAY))).toBe('Échéance demain');
  });

  it('treats a pending invoice past its due date as late', () => {
    expect(invoiceTodo(inv({ status: 'pending', due: '2026-12-01' }), 1, TODAY)?.kind).toBe('late');
  });

  it('asks to issue a draft', () => {
    expect(invoiceTodo(inv({ status: 'draft' }), 0, TODAY)).toEqual({ kind: 'draft', line: 'Brouillon · pas encore émise' });
  });

  it('is gone once paid or nothing is due', () => {
    expect(invoiceTodo(inv({ status: 'paid' }), 0, TODAY)).toBeNull();
    expect(invoiceTodo(inv({ status: 'pending', due: '2026-12-12' }), 0, TODAY)).toBeNull();
  });
});

describe('dueNote', () => {
  it('gives the total and the lateness with the due date', () => {
    expect(dueNote(inv({}), 1_200_000, 450_000, TODAY)).toBe(`sur ${fmt(1200000)} · en retard de 12${NB}j (échéance 25 nov.)`);
  });
  it('gives the days left before the due date', () => {
    expect(dueNote(inv({ status: 'pending', due: '2026-12-12' }), 1_200_000, 450_000, TODAY)).toBe(`sur ${fmt(1200000)} · échéance dans 5${NB}j`);
  });
  it('says settled, or not issued', () => {
    expect(dueNote(inv({ status: 'paid' }), 1_200_000, 0, TODAY)).toBe(`sur ${fmt(1200000)} · soldée`);
    expect(dueNote(inv({ status: 'draft' }), 1_200_000, 1_200_000, TODAY)).toBe('pas encore émise');
  });
});

describe('payment terms', () => {
  it('reads the days of the organisation terms', () => {
    expect(termDays('Net 30 jours')).toBe(30);
    expect(termDays('Net 14 jours')).toBe(14);
    expect(termDays('À réception')).toBe(0);
    expect(termDays('Fin de mois')).toBeNull();
    expect(termDays(undefined)).toBeNull();
  });
  it('reads an invoice own term from its dates', () => {
    expect(invoiceTermDays({ issued: '2026-10-26', due: '2026-11-25' })).toBe(30);
    expect(invoiceTermDays({ issued: '2026-10-26', due: '' })).toBeNull();
  });
});

describe('clientCardFigures', () => {
  const invoices = [
    inv({ id: 'A', amount: 1_200_000, status: 'overdue' }),                          // 450 000 left, late
    inv({ id: 'B', amount: 1_000_000, status: 'overdue', due: '2026-11-30' }),       // late in full
    inv({ id: 'C', amount: 400_000, status: 'pending', due: '2026-12-20' }),
    inv({ id: 'D', amount: 300_000, status: 'paid', issued: '2026-09-01', due: '2026-10-01' }),
    inv({ id: 'E', amount: 500_000, status: 'paid', issued: '2026-10-01', due: '2026-10-31' }),
    inv({ id: 'X', client: 'C-02', amount: 9_000_000, status: 'overdue' }),         // another client
    inv({ id: 'F', amount: 700_000, status: 'draft' }),
  ];
  const payments = [
    pay('A', 750_000, '2026-11-10'),
    pay('D', 300_000, '2026-09-21'), // 20 days
    pay('E', 500_000, '2026-10-27'), // 26 days
  ];

  it('counts the open invoices, the late part and the average delay', () => {
    const f = clientCardFigures('C-01', { invoices, payments, creditNotes: [] }, { org: 'Net 30 jours' }, TODAY);
    expect(f).toEqual({
      balance: 1_850_000,
      balanceNote: 'sur 3 factures ouvertes',
      lateNote: `dont ${fmt(1450000)} en retard`,
      delay: `23${NB}j`,
      delayNote: `sur les 6 derniers mois · vous accordez 30${NB}j`,
    });
  });

  it('takes credit notes off the balance', () => {
    const f = clientCardFigures('C-01', { invoices, payments, creditNotes: [{ invoiceId: 'C', amount: 400_000 }] }, {}, TODAY);
    expect(f.balance).toBe(1_450_000);
    expect(f.balanceNote).toBe('sur 2 factures ouvertes');
  });

  it('falls back on the invoice own term, and says when nothing was settled', () => {
    const f = clientCardFigures('C-01', { invoices: invoices.filter(i => i.status !== 'paid'), payments: [], creditNotes: [] }, { invoice: invoices[0] }, TODAY);
    expect(f.delay).toBe('—');
    expect(f.delayNote).toBe(`aucune facture soldée en 6 mois · échéance 30${NB}j`);
  });

  it('says « à réception » and handles a client with nothing open', () => {
    const f = clientCardFigures('C-03', { invoices, payments, creditNotes: [] }, { org: 'À réception' }, TODAY);
    expect(f.balanceNote).toBe('aucune facture ouverte');
    expect(f.lateNote).toBeUndefined();
    expect(f.delayNote).toBe('aucune facture soldée en 6 mois · paiement à réception');
  });

  it('says one open invoice in the singular', () => {
    const f = clientCardFigures('C-02', { invoices, payments, creditNotes: [] }, {}, TODAY);
    expect(f.balanceNote).toBe('sur 1 facture ouverte');
  });
});
