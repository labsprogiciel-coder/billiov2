import { describe, expect, it } from 'vitest';
import type { LineItem, Product } from '@/lib/schemas';
import { serialsNote, duplicateSerials, parseSerials, serialProblems, correctionDelta, fmtDelta, fmtQty, isTracked, linesStock, runningStock, shortLines, stockCsvRows, stockFigures, stockState, type StockMovement } from '@/lib/stock';

const good = (id: string, over: Partial<Product> = {}): Product =>
  ({ id, name: id, sku: id.toUpperCase(), type: 'product', unit: 'sac', price: 100, tax: 18, used: 0, ico: '', color: '', trackStock: true, ...over });
const line = (id: string, productId: string | undefined, qty: number): LineItem => ({ id, desc: id, unit: 'sac', qty, price: 100, productId });

describe('isTracked', () => {
  it('is for goods with the option only, never a service', () => {
    expect(isTracked(good('a'))).toBe(true);
    expect(isTracked(good('a', { trackStock: false }))).toBe(false);
    expect(isTracked(good('a', { type: 'service' }))).toBe(false);
    expect(isTracked(undefined)).toBe(false);
  });
});

describe('stockState', () => {
  it('is out at zero or below, low under the alert', () => {
    expect(stockState(0, 10)).toBe('out');
    expect(stockState(-8)).toBe('out');
    expect(stockState(9, 10)).toBe('low');
    expect(stockState(10, 10)).toBe('ok');
    expect(stockState(1)).toBe('ok');
  });
});

describe('fmtQty', () => {
  it('uses a true minus sign and signs a movement', () => {
    expect(fmtQty(-8)).toBe('−8');
    expect(fmtQty(2.5)).toBe('2,5');
    expect(fmtDelta(100)).toBe('+100');
    expect(fmtDelta(-20)).toBe('−20');
  });
});

describe('linesStock', () => {
  const products = [good('cim'), good('fer'), good('tol'), good('liv', { type: 'service' }), good('free', { trackStock: false })];
  const levels = { cim: { qty: 128 }, fer: { qty: 12 }, tol: { qty: 0 } };

  it('says what is left after the document, and warns without blocking', () => {
    const s = linesStock([line('1', 'cim', 20), line('2', 'fer', 20), line('3', 'tol', 10), line('4', 'liv', 1), line('5', 'free', 3), line('6', undefined, 1)], products, levels);
    expect(s['1']).toEqual({ stock: 128, after: 108, level: 'ok' });
    expect(s['2']).toEqual({ stock: 12, after: -8, level: 'short' });
    expect(s['3']).toEqual({ stock: 0, after: -10, level: 'out' });
    expect(Object.keys(s)).toEqual(['1', '2', '3']);
    expect(shortLines(s)).toBe(2);
  });

  it('shares the stock between two lines of the same product', () => {
    const s = linesStock([line('1', 'fer', 8), line('2', 'fer', 8)], products, levels);
    expect(s['1'].after).toBe(-4);
    expect(s['2']).toEqual({ stock: 12, after: -4, level: 'short' });
  });

  it('counts a product without any movement as empty', () => {
    expect(linesStock([line('1', 'cim', 1)], products, {})['1']).toEqual({ stock: 0, after: -1, level: 'out' });
  });
});

describe('serial numbers', () => {
  const products = [good('hp', { trackSerials: true }), good('sam', { trackSerials: true, serialLabel: 'IMEI' }), good('cim')];
  const sold = (id: string, productId: string, qty: number, serials?: string[]): LineItem => ({ ...line(id, productId, qty), serials });

  it('reads the numbers typed or scanned, one per line, without duplicates', () => {
    expect(parseSerials(' 5cd1 \n5CD2,5cd1;\n\n3501 2')).toEqual(['5CD1', '5CD2', '3501 2']);
    expect(parseSerials('')).toEqual([]);
  });

  it('asks for one number per unit sold, once', () => {
    expect(serialProblems([sold('1', 'hp', 2, ['5CD1', '5CD2']), sold('2', 'cim', 5)], products)).toEqual({});
    expect(serialProblems([sold('1', 'hp', 2, ['5CD1'])], products)).toEqual({ '1': 'Indiquez le numéro de série de chaque unité (1 sur 2).' });
    expect(serialProblems([sold('1', 'sam', 1)], products)).toEqual({ '1': 'Indiquez l’IMEI de chaque unité (0 sur 1).' });
    expect(serialProblems([sold('1', 'hp', 1.5, ['5CD1'])], products)['1']).toMatch(/entier/);
  });

  it('prints the units under a line, as IMEI when they all are', () => {
    expect(serialsNote({ serials: ['5cd1', '5CD2'] })).toBe('N° de série : 5CD1, 5CD2');
    expect(serialsNote({ serials: ['350123456789012'] })).toBe('IMEI : 350123456789012');
    expect(serialsNote({ units: [{ serial: '5CD1' }] })).toBe('N° de série : 5CD1');
    expect(serialsNote({})).toBe('');
  });

  it('refuses the same unit twice, on one line or two', () => {
    expect(serialProblems([sold('1', 'hp', 2, ['5cd1', '5CD1 '])], products)['1']).toBe('L’unité 5CD1 est indiquée deux fois.');
    const two = serialProblems([sold('1', 'hp', 1, ['5CD1']), sold('2', 'hp', 1, ['5cd1'])], products);
    expect(Object.keys(two)).toEqual(['1', '2']);
    // The same number on two different products is two different units
    expect(duplicateSerials([sold('1', 'hp', 1, ['X1']), sold('2', 'sam', 1, ['X1'])])).toEqual([]);
  });
});

describe('runningStock', () => {
  it('gives the stock after each movement, newest first', () => {
    const m = (qty: number): StockMovement => ({ id: String(qty), productId: 'cim', qty, kind: 'sale', movedAt: '', createdAt: '' });
    expect(runningStock([m(-20), m(5), m(100), m(23)], 108)).toEqual([108, 128, 123, 23]);
  });
});

describe('correctionDelta', () => {
  it('is the difference with the count, and nothing for an unchanged or invalid count', () => {
    expect(correctionDelta(128, 125)).toBe(-3);
    expect(correctionDelta(-8, 0)).toBe(8);
    expect(correctionDelta(5, 5)).toBeNull();
    expect(correctionDelta(5, -1)).toBeNull();
    expect(correctionDelta(5, NaN)).toBeNull();
  });
});

describe('stockFigures and export', () => {
  const products = [good('cim', { stockAlert: 40 }), good('fer', { stockAlert: 50 }), good('tol'), good('liv', { type: 'service' })];
  const levels = { cim: { qty: 128 }, fer: { qty: 12 } };
  it('counts tracked goods, low and out', () => {
    expect(stockFigures(products, levels)).toEqual({ tracked: 3, low: 1, out: 1 });
  });
  it('exports tracked goods only', () => {
    expect(stockCsvRows(products, levels)).toEqual([
      ['CIM', 'cim', 'sac', 128, 40, 'En stock'],
      ['FER', 'fer', 'sac', 12, 50, 'Stock bas'],
      ['TOL', 'tol', 'sac', 0, '', 'Rupture'],
    ]);
  });
});
