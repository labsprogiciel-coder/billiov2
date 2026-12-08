// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '@/lib/schemas';
import type { StockMovement } from '@/lib/stock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const moves: { list: StockMovement[] | Error } = { list: [] };
vi.mock('@/context/AppContext', () => ({ useApp: () => ({ orgId: 'org' }) }));
vi.mock('@/lib/api/stock', () => ({
  MOVEMENTS_LIMIT: 200,
  fetchProductMovements: vi.fn(async () => { if (moves.list instanceof Error) throw moves.list; return moves.list; }),
  fetchStockLevels: vi.fn(async () => ({})),
}));

import StockMoveDialog from '@/components/products/StockMoveDialog';

const N = ' ';
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  moves.list = [];
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const product: Product = { id: 'p1', name: 'Ciment CIMAF 50 kg', sku: 'CIM-50', type: 'product', unit: 'sac', price: 5000, tax: 18, used: 0, ico: '', color: '', trackStock: true, stockAlert: 50 };
const mv = (qty: number, over: Partial<StockMovement> = {}): StockMovement =>
  ({ id: crypto.randomUUID(), productId: 'p1', qty, kind: 'receipt', movedAt: '2026-12-01', createdAt: '2026-12-01T08:00:00Z', ...over });

type Props = Parameters<typeof StockMoveDialog>[0];
const render = async (props: Partial<Props>) => {
  await act(async () => root.render(h(StockMoveDialog, {
    product, kind: 'receipt', pageQty: 0, onSubmit: () => Promise.resolve(), onClose: () => {}, ...props,
  })));
};
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const byLabel = <T extends HTMLElement = HTMLInputElement>(text: string): T => {
  const label = Array.from(document.querySelectorAll('label')).find(l => l.textContent?.startsWith(text))!;
  return document.getElementById(label.htmlFor) as T;
};
function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); });
}
const submit = async () => { await act(async () => { $('button[type="submit"]').click(); }); };
const text = (sel: string) => $(sel).textContent?.replace(/\s+/g, ' ');

describe('StockMoveDialog · entrée', () => {
  it('is a modal titled « Entrée de marchandise » with the product and its stock', async () => {
    moves.list = [mv(-30, { kind: 'sale' }), mv(30, { kind: 'opening' })];
    await render({});
    const dialog = $('[role="dialog"]');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(text('.inv-modal-title')).toBe('Entrée de marchandise');
    expect($('.stk-dialog-sub').textContent).toBe(`Ciment CIMAF 50 kg · stock actuel 0${N}sac · seuil 50`);
  });

  it('shows the stock after the entry and saves a receipt', async () => {
    moves.list = [mv(8, { supplier: 'CIMAF Burkina' })];
    const onSubmit = vi.fn(() => Promise.resolve());
    await render({ onSubmit });
    expect(document.querySelectorAll('datalist option')).toHaveLength(1);
    type(byLabel('Quantité reçue'), '200');
    expect($('.input-affix .suffix').textContent).toBe('sacs');
    expect($('.stk-dialog-after').textContent).toBe(`Stock après l’entrée${N}: 208${N}sacs · état OK`);
    type(byLabel('Fournisseur'), 'CIMAF Burkina');
    type(byLabel('Bon de livraison'), 'BL-0457');
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ productId: 'p1', kind: 'receipt', qty: 200, supplier: 'CIMAF Burkina', reference: 'BL-0457' }), 8);
  });

  it('asks for a quantity and keeps a refused save open with its reason', async () => {
    const onSubmit = vi.fn(() => Promise.reject(new Error('Le stock de ce produit n’est pas suivi.')));
    await render({ onSubmit });
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(text('.pay-dialog-error')).toBe('Indiquez la quantité reçue.');
    type(byLabel('Quantité reçue'), '5');
    await submit();
    expect(text('.pay-dialog-error')).toBe('Le stock de ce produit n’est pas suivi.');
    expect($('[role="dialog"]')).toBeTruthy();
  });
});

describe('StockMoveDialog · correction', () => {
  it('records the difference with the counted stock, with its reason', async () => {
    moves.list = [mv(50)];
    const onSubmit = vi.fn(() => Promise.resolve());
    await render({ kind: 'correction', onSubmit });
    expect(text('.inv-modal-title')).toBe('Corriger le stock');
    type(byLabel('Stock compté'), '45');
    expect($('.stk-dialog-after').textContent).toBe(`Stock après la correction${N}: 45${N}sacs · écart −5 · état Bas`);
    type(byLabel('Motif'), 'Casse');
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'correction', qty: -5, reason: 'Casse' }), 50);
  });

  it('takes a signed difference instead', async () => {
    moves.list = [mv(50)];
    const onSubmit = vi.fn(() => Promise.resolve());
    await render({ kind: 'correction', onSubmit });
    await act(async () => { Array.from(document.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(b => b.textContent?.startsWith('Écart'))!.click(); });
    type(byLabel('Écart'), '−50');
    expect($('.stk-dialog-after').textContent).toContain('état Rupture');
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ qty: -50 }), 50);
  });

  it('cannot correct while the current stock is unknown', async () => {
    moves.list = new Error('offline');
    await render({ kind: 'correction', pageQty: 12 });
    expect($<HTMLButtonElement>('button[type="submit"]').disabled).toBe(true);
    expect(text('.pay-dialog-error')).toContain('n’a pas pu être lu');
  });
});
