import { describe, expect, it } from 'vitest';
import type { Product } from '@/lib/schemas';
import type { StockLevels } from '@/lib/stock';
import {
  agoLine, correctionFrom, daysLine, lastMoveText, moveConfirmSub, moveConfirmText, pastSuppliers, qtyWithUnit, readQty,
  soldLine, stockGroupOf, stockGroupSummary, stockRowOrder, stockStripFigures, stockStripItems, undoMovement, unitFor,
} from '@/lib/stock-table';

const N = ' ';
const good = (id: string, over: Partial<Product> = {}): Product =>
  ({ id, name: id, sku: id.toUpperCase(), type: 'product', unit: 'sac', price: 1000, tax: 18, used: 0, ico: '', color: '', trackStock: true, ...over });
const lv = (q: Record<string, number>): StockLevels => Object.fromEntries(Object.entries(q).map(([k, qty]) => [k, { qty }]));

describe('unitFor', () => {
  it('puts a unit in the plural from 2', () => {
    expect(unitFor('sac', 0)).toBe('sac');
    expect(unitFor('sac', 1)).toBe('sac');
    expect(unitFor('sac', 1.5)).toBe('sac');
    expect(unitFor('sac', 2)).toBe('sacs');
    expect(unitFor('seau', 200)).toBe('seaux');
    expect(unitFor('unité', 900)).toBe('unités');
    expect(unitFor('sac de 50 kg', 3)).toBe('sacs de 50 kg');
  });
  it('leaves symbols and words already in the plural form alone', () => {
    expect(unitFor('kg', 12)).toBe('kg');
    expect(unitFor('m²', 12)).toBe('m²');
    expect(unitFor('L', 12)).toBe('L');
    expect(unitFor('pce.', 12)).toBe('pce.');
    expect(unitFor('colis', 12)).toBe('colis');
    expect(unitFor('prix', 12)).toBe('prix');
  });
  it('writes the quantity with a non-breaking space', () => {
    expect(qtyWithUnit(2400, 'unité')).toBe(`2${N}400${N}unités`);
    expect(qtyWithUnit(0, 'sac')).toBe(`0${N}sac`);
  });
});

describe('grey lines', () => {
  it('says what sold over 30 days', () => {
    expect(soldLine(120, 'sac')).toBe(`vendu 120${N}sacs en 30${N}j`);
    expect(soldLine(0, 'sac')).toBe(`aucune vente en 30${N}j`);
    expect(soldLine(undefined, 'sac')).toBe(`aucune vente en 30${N}j`);
  });
  it('says how many days of sales are left', () => {
    expect(daysLine(12, 75)).toBe(`≈${N}4${N}jours de ventes`);
    expect(daysLine(0, 120)).toBe(`≈${N}0${N}jour de ventes`);
    expect(daysLine(3, 90)).toBe(`≈${N}1${N}jour de ventes`);
    expect(daysLine(10, 0)).toBe('sans vente récente');
    expect(daysLine(0, undefined)).toBe(`≈${N}0${N}jour de ventes`);
    expect(daysLine(5000, 1)).toBe('plus d’un an de ventes');
  });
  it('says how long ago, by calendar day', () => {
    const now = new Date(2026, 11, 7, 9, 0);
    expect(agoLine(new Date(2026, 11, 7, 8, 0).toISOString(), now)).toBe('aujourd’hui');
    expect(agoLine(new Date(2026, 11, 6, 23, 0).toISOString(), now)).toBe('hier');
    expect(agoLine(new Date(2026, 11, 5, 1, 0).toISOString(), now)).toBe(`il y a 2${N}j`);
    expect(agoLine('pas une date', now)).toBe('');
  });
});

describe('stockRowOrder', () => {
  it('lists ruptures, then under the threshold (emptiest first), then the rest by name', () => {
    const list = [
      good('brique', { name: 'Brique', stockAlert: 10 }),
      good('tole', { name: 'Tôle', stockAlert: 40 }),
      good('ciment', { name: 'Ciment', stockAlert: 50 }),
      good('agglo', { name: 'Agglo', stockAlert: 10 }),
      good('fer', { name: 'Fer', stockAlert: 100 }),
      good('peinture', { name: 'Peinture', stockAlert: 10 }),
      good('service', { type: 'service' }),
    ];
    const levels = lv({ brique: 2400, tole: 12, ciment: 0, agglo: 50, fer: -2, peinture: 8 });
    expect(stockRowOrder(list, levels).map(p => p.id)).toEqual(['fer', 'ciment', 'tole', 'peinture', 'agglo', 'brique']);
  });
  it('groups under the threshold and ruptures together', () => {
    expect(stockGroupOf(0, 10)).toBe('restock');
    expect(stockGroupOf(5, 10)).toBe('restock');
    expect(stockGroupOf(10, 10)).toBe('ok');
    expect(stockGroupOf(3)).toBe('ok');
  });
  it('sums up each group', () => {
    const rows = [good('a'), good('b'), good('c')];
    expect(stockGroupSummary('restock', rows, lv({ a: 0, b: 2, c: 3 }))).toBe(`3${N}produits · 1 en rupture`);
    expect(stockGroupSummary('restock', [good('b')], lv({ b: 2 }))).toBe(`1${N}produit`);
    expect(stockGroupSummary('ok', rows, lv({}))).toBe(`3${N}produits · ordre alphabétique`);
  });
});

describe('strip', () => {
  const now = new Date('2026-12-07T10:00:00Z');
  const list = [
    good('ciment', { name: 'Ciment CIMAF', stockAlert: 50, price: 5000 }),
    good('fer', { name: 'Fer à béton 12 mm', stockAlert: 100, price: 3000 }),
    good('tole', { name: 'Tôle', stockAlert: 40, price: 10_000 }),
    good('brique', { name: 'Brique', stockAlert: 500, price: 1000 }),
  ];
  const levels = lv({ ciment: 0, fer: -3, tole: 12, brique: 2400 });
  it('counts under the threshold, ruptures sold this week and the value at the selling price', () => {
    const last = new Map([['ciment', '2026-12-05T08:00:00Z'], ['fer', '2026-11-20T08:00:00Z']]);
    const f = stockStripFigures(list, levels, last, now);
    expect(f).toEqual({ tracked: 4, under: 3, out: 2, outSoldThisWeek: 1, outNames: ['Fer à béton 12 mm', 'Ciment CIMAF'], value: 12 * 10_000 + 2400 * 1000 });
    const items = stockStripItems(f, true);
    expect(items.map(i => [i.label, i.value, i.unit])).toEqual([
      ['Sous le seuil', '3', 'produits'], ['En rupture', '2', 'produits'], ['Valeur en stock', `2,52${N}M`, 'F CFA'],
    ]);
    expect(items[0].note).toBe(`sur 4${N}produits suivis`);
    expect(items[1].delta).toEqual({ text: '1 vendu cette semaine', tone: 'late' });
    expect(items[1].note).toBe('Fer à béton 12 mm, Ciment CIMAF');
    expect(items[2].note).toBe(`au prix de vente · 4${N}produits`);
  });
  it('shows no pill without the sales, nor when no rupture sold', () => {
    const f = stockStripFigures(list, levels, null, now);
    expect(f.outSoldThisWeek).toBe(0);
    expect(stockStripItems(f, false)[1].delta).toBeUndefined();
  });
  it('says when nothing is out, and writes small values in full', () => {
    const items = stockStripItems(stockStripFigures([good('a', { price: 100 })], lv({ a: 20 }), new Map(), now), true);
    expect(items[1]).toMatchObject({ value: '0', unit: 'produit', note: 'aucun produit à zéro', tone: 'good' });
    expect(items[2].value).toBe(`2${N}000`);
    expect(items[0].note).toBe(`sur 1${N}produit suivi`);
  });
});

describe('dialog', () => {
  it('reads typed quantities', () => {
    expect(readQty('200')).toBe(200);
    expect(readQty(' 1,5 ')).toBe(1.5);
    expect(readQty('−3')).toBe(-3);
    expect(readQty('+5')).toBe(5);
    expect(readQty(`2${N}400`)).toBe(2400);
    expect(readQty('')).toBeNaN();
    expect(readQty('abc')).toBeNaN();
  });
  it('turns a count or a difference into the correction', () => {
    expect(correctionFrom('counted', '45', 50)).toEqual({ delta: -5 });
    expect(correctionFrom('counted', '50', 50)).toHaveProperty('error');
    expect(correctionFrom('counted', '-1', 50)).toHaveProperty('error');
    expect(correctionFrom('counted', '', 50)).toHaveProperty('error');
    expect(correctionFrom('delta', '−3', 50)).toEqual({ delta: -3 });
    expect(correctionFrom('delta', '+5', 0)).toEqual({ delta: 5 });
    expect(correctionFrom('delta', '0', 50)).toHaveProperty('error');
    expect(correctionFrom('delta', '-60', 50)).toHaveProperty('error');
    // An oversold stock (−5) can be raised, even if it stays negative
    expect(correctionFrom('delta', '+3', -5)).toEqual({ delta: 3 });
    expect(correctionFrom('delta', '-1', -5)).toHaveProperty('error');
  });
  it('words the confirmation line', () => {
    expect(moveConfirmText('receipt', 200, 'seau', 'Peinture 20 L', 8)).toBe(`Entrée enregistrée${N}: +200${N}seaux · Peinture 20 L · stock 8 → 208`);
    expect(moveConfirmText('correction', -3, 'sac', 'Ciment', 50)).toBe(`Correction enregistrée${N}: −3${N}sacs · Ciment · stock 50 → 47`);
    expect(moveConfirmSub(8, 208, 50)).toBe(`«${N}Annuler${N}» ajoute un mouvement «${N}Annulation${N}» · passe dans «${N}En stock${N}» dans 8${N}s`);
    expect(moveConfirmSub(60, 40, 50)).toContain(`passe dans «${N}À réapprovisionner${N}»`);
    expect(moveConfirmSub(60, 70, 50)).toBe(`«${N}Annuler${N}» ajoute un mouvement «${N}Annulation${N}»`);
  });
  it('undoes a movement with the inverse correction', () => {
    expect(undoMovement({ productId: 'p', qty: 200, kind: 'receipt', reference: 'BL-0457' }))
      .toEqual({ productId: 'p', kind: 'correction', qty: -200, reason: 'Annulation', note: 'entrée annulée (BL-0457)' });
    expect(undoMovement({ productId: 'p', qty: -3, kind: 'correction' }))
      .toEqual({ productId: 'p', kind: 'correction', qty: 3, reason: 'Annulation', note: 'correction annulée' });
  });
  it('lists past suppliers once, most recent first', () => {
    expect(pastSuppliers([
      { kind: 'receipt', supplier: 'CIMAF Burkina' }, { kind: 'sale' }, { kind: 'receipt', supplier: ' cimaf burkina ' },
      { kind: 'receipt', supplier: 'Diacfa' }, { kind: 'receipt' },
    ])).toEqual(['CIMAF Burkina', 'Diacfa']);
  });
});

describe('lastMoveText', () => {
  const ref = (id: string) => (id === 'F7' ? 'FAC-0142' : id);
  it('names the receipt by its delivery note', () => {
    expect(lastMoveText({ lastKind: 'receipt', lastReference: 'BL-0451' })).toBe('Entrée · BL-0451');
    expect(lastMoveText({ lastKind: 'receipt', lastReference: '  BL-0451 ' })).toBe('Entrée · BL-0451');
  });
  it('is the kind alone without a reference', () => {
    expect(lastMoveText({ lastKind: 'receipt' })).toBe('Entrée');
    expect(lastMoveText({ lastKind: 'receipt', lastReference: '   ' })).toBe('Entrée');
    expect(lastMoveText({ lastKind: 'correction' })).toBe('Correction');
  });
  it('names a sale by its invoice, a return by its credit note, before any reference', () => {
    expect(lastMoveText({ lastKind: 'sale', lastInvoiceId: 'F7', lastReference: 'BL-0451' }, ref)).toBe('Sortie · FAC-0142');
    expect(lastMoveText({ lastKind: 'sale', lastInvoiceId: 'F9' }, ref)).toBe('Sortie · F9');
    expect(lastMoveText({ lastKind: 'sale', lastInvoiceId: 'F9' })).toBe('Sortie · F9');
    expect(lastMoveText({ lastKind: 'return', lastCreditNoteId: 'AV-0009', lastReference: 'X' })).toBe('Retour · AV-0009');
  });
  it('shows the reference of an opening or a correction', () => {
    expect(lastMoveText({ lastKind: 'opening', lastReference: 'INV-2026' })).toBe('Stock de départ · INV-2026');
    expect(lastMoveText({ lastKind: 'correction', lastReference: 'Comptage 12' })).toBe('Correction · Comptage 12');
  });
  it('is null without a last movement', () => {
    expect(lastMoveText({})).toBeNull();
    expect(lastMoveText({ lastReference: 'BL-0451' })).toBeNull();
  });
});
