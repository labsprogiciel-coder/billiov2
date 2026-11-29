import { describe, expect, it } from 'vitest';
import { documentTerms, draftProblem, dueFrom, duplicateLine, editorTotals, issueProblem, lineProblems, moveLine } from '@/lib/invoice-editor';
import type { LineItem } from '@/lib/schemas';

const line = (id: string, desc: string, qty: number, price: number): LineItem => ({ id, desc, qty, price, unit: 'unité' });

describe('editorTotals', () => {
  it('applies the discount before VAT and ignores empty lines', () => {
    const t = editorTotals([line('a', 'Conseil', 2, 50_000), line('b', '', 1, 0)], 10, true);
    expect(t).toEqual({ subtotal: 100_000, discount: 10_000, net: 90_000, tax: 16_200, total: 106_200, withholding: null, toPay: 106_200,
      groups: [{ code: 'B', label: 'TVA taxable 1', rate: 0.18, base: 90_000, tax: 16_200 }] });
  });
  it('takes the service withholding off what is to pay, on the amount after discount (as the PDF)', () => {
    const t = editorTotals([line('a', 'Conseil', 2, 50_000)], 10, true, 'resident-with-ifu');
    expect(t.withholding).toBe(4_500);
    expect(t.toPay).toBe(106_200 - 4_500);
  });
  it('withholds nothing under the threshold', () => {
    const t = editorTotals([line('a', 'Conseil', 1, 40_000)], 0, true, 'resident-with-ifu');
    expect(t.withholding).toBeNull();
    expect(t.toPay).toBe(t.total);
  });
  it('charges no VAT outside the VAT regime', () => {
    expect(editorTotals([line('a', 'Conseil', 1, 50_000)], 0, false).total).toBe(50_000);
  });
});

describe('lineProblems', () => {
  it('flags each bad line, and a zero amount', () => {
    const p = lineProblems([line('a', '', 1, 10), line('b', 'X', 0, 10), line('c', 'Y', 1, 0), line('d', 'Z', 1, 5), line('e', '', 1, 0)]);
    expect(Object.keys(p).sort()).toEqual(['a', 'b', 'c']);
    expect(p.c).toMatch(/Montant nul/);
  });
});

describe('draft and issue checks', () => {
  const ok = [line('a', 'Conseil', 1, 10)];
  it('needs a client, a line and a due date after the billing date', () => {
    expect(draftProblem('', '2026-11-15', '2026-11-29', ok)).toMatch(/client/);
    expect(draftProblem('C1', '2026-11-15', '2026-11-29', [])).toMatch(/ligne/);
    expect(draftProblem('C1', '2026-11-15', '2026-11-01', ok)).toMatch(/échéance/);
    expect(draftProblem('C1', '2026-11-15', '2026-11-29', ok)).toBeNull();
  });
  it('speaks of the validity date for a quote', () => {
    expect(draftProblem('C1', '2026-11-15', '2026-11-01', ok, true)).toMatch(/validité/);
  });
  it('lets a zero line be saved as a draft but not issued', () => {
    const zero = [...ok, line('b', 'Offert', 1, 0)];
    expect(draftProblem('C1', '2026-11-15', '2026-11-29', zero)).toBeNull();
    expect(issueProblem('C1', '2026-11-15', '2026-11-29', zero)).toMatch(/montant nul/);
  });
});

describe('lines and terms (PRO-186)', () => {
  const l = (id: string, over: Partial<LineItem> = {}): LineItem => ({ id, desc: id, unit: 'unité', qty: 1, price: 100, ...over });

  it('moves a line, and leaves the lines alone when out of range', () => {
    const lines = [l('a'), l('b'), l('c')];
    expect(moveLine(lines, 0, 2).map(x => x.id)).toEqual(['b', 'c', 'a']);
    expect(moveLine(lines, 2, 0).map(x => x.id)).toEqual(['c', 'a', 'b']);
    expect(moveLine(lines, 1, 1)).toBe(lines);
    expect(moveLine(lines, 0, 3)).toBe(lines);
    expect(moveLine(lines, -1, 0)).toBe(lines);
  });

  it('duplicates a line right after it, without its serial numbers', () => {
    const lines = [l('a', { detail: 'Bleu', productId: 'P', serials: ['5CD1'] }), l('b')];
    const out = duplicateLine(lines, 'a', 'n');
    expect(out.map(x => x.id)).toEqual(['a', 'n', 'b']);
    expect(out[1]).toEqual({ id: 'n', desc: 'a', unit: 'unité', qty: 1, price: 100, detail: 'Bleu', productId: 'P' });
    expect(lines[0].serials).toEqual(['5CD1']);
    expect(duplicateLine(lines, 'zz', 'n')).toBe(lines);
  });

  it('counts due dates from the date of the document', () => {
    expect(dueFrom('2026-11-29', '+14')).toBe('2026-12-13');
    expect(dueFrom('2026-12-20', '+30')).toBe('2027-01-19');
    expect(dueFrom('2026-11-29', 'eom')).toBe('2026-11-30');
    expect(dueFrom('2028-02-10', 'eom')).toBe('2028-02-29');
    expect(dueFrom('2026-12-31', 'eom')).toBe('2026-12-31');
    expect(dueFrom('', '+14')).toBe('');
  });

  it('uses the document’s own terms, else those of Paramètres, else the usual ones', () => {
    const org = { paymentTerms: 'Net 30 jours', deliveryTerms: '' };
    expect(documentTerms({ paymentTerms: 'Comptant', deliveryTerms: ' ' }, org)).toEqual({ payment: 'Comptant', delivery: 'À convenir' });
    expect(documentTerms(undefined, org)).toEqual({ payment: 'Net 30 jours', delivery: 'À convenir' });
    expect(documentTerms({}, {})).toEqual({ payment: 'Net 14 jours', delivery: 'À convenir' });
  });
});
