// @vitest-environment jsdom
// The Stock page, lot 3: strip, urgency groups, row icon buttons, the dialog and its « Annuler ».
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '@/lib/schemas';
import type { StockLevels, StockMovement } from '@/lib/stock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const good = (id: string, name: string, over: Partial<Product> = {}): Product =>
  ({ id, name, sku: id.toUpperCase(), type: 'product', unit: 'sac', price: 1000, tax: 18, used: 0, ico: '', color: '', trackStock: true, ...over });
const app = {
  orgId: 'org', invoices: [], loading: false, showToast: vi.fn(), userRole: 'owner', clientsMap: {},
  products: [
    good('cim', 'Ciment CIMAF', { stockAlert: 50 }),
    good('tol', 'Tôle bac', { stockAlert: 40, unit: 'feuille' }),
    good('brq', 'Brique creuse', { stockAlert: 500, unit: 'unité' }),
    good('agg', 'Agglo', { stockAlert: 10 }),
  ],
};
const state: { levels: StockLevels } = { levels: {} };
const reload = vi.fn();
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => ({ writable: true }) }));
vi.mock('@/lib/use-modules', () => ({ useModules: () => ({ stock: true }) }));
vi.mock('@/lib/use-stock', () => ({ useStockLevels: () => ({ levels: state.levels, failed: false, reload }) }));
const added: unknown[] = [];
vi.mock('@/lib/api/stock', () => ({
  MOVEMENTS_LIMIT: 200,
  fetchRecentSales: vi.fn(async () => ({ sold: new Map([['cim', 120], ['tol', 75]]), lastSaleAt: new Map([['cim', new Date(Date.now() - 2 * 86_400_000).toISOString()]]) })),
  fetchProductMovements: vi.fn(async (_o: string, id: string) => [{ id: 'm0', productId: id, qty: state.levels[id]?.qty ?? 0, kind: 'opening', movedAt: '', createdAt: '' }]),
  fetchStockLevels: vi.fn(async () => state.levels),
  addStockMovement: vi.fn(async (_o: string, m: Partial<StockMovement>) => { added.push(m); return { id: `m${added.length}`, movedAt: '', createdAt: '', ...m }; }),
  stockError: () => null,
}));
vi.mock('@/components/products/StockPanel', () => ({ default: (p: { mode: string }) => h('div', { 'data-panel': p.mode }) }));

import StockPage from '@/pages/StockPage';

const N = ' ';
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  added.length = 0;
  reload.mockClear();
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  state.levels = { cim: { qty: 0, lastAt: at, lastKind: 'sale', lastInvoiceId: 'FAC-0142' }, tol: { qty: 12 }, brq: { qty: 2400, lastAt: at, lastKind: 'receipt', lastReference: 'BL-0451' }, agg: { qty: 30 } };
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const render = async () => { await act(async () => root.render(h(MemoryRouter, null, h(StockPage)))); };
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const $$ = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const button = (label: string, within: ParentNode = document) => Array.from(within.querySelectorAll<HTMLButtonElement>('button')).find(b => b.getAttribute('aria-label')?.startsWith(label) || b.textContent?.trim() === label)!;
const rowOf = (name: string) => $$('tbody tr').find(r => r.textContent?.includes(name))!;
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event('input', { bubbles: true })); });
}

describe('StockPage', () => {
  it('shows the strip with its context', async () => {
    await render();
    const cards = $$('.dt-strip > div').map(d => d.textContent);
    expect(cards[0]).toBe(`Sous le seuil2produitssur 4${N}produits suivis`);
    expect(cards[1]).toBe('En rupture1produit1 vendu cette semaineCiment CIMAF');
    expect(cards[2]).toContain('Valeur en stock');
    expect(cards[2]).toContain(`au prix de vente · 4${N}produits`);
  });

  it('lists what to restock first, then the rest by name, with the pace of sales', async () => {
    await render();
    expect($$('.dt-group-label').map(e => e.textContent)).toEqual(['À réapprovisionner', 'En stock']);
    expect($$('.dt-group-sum').map(e => e.textContent)).toEqual([`2${N}produits · 1 en rupture`, `2${N}produits · ordre alphabétique`]);
    expect($$('tbody tr:not(.dt-group-head) .stk-name').map(e => e.textContent)).toEqual(['Ciment CIMAF', 'Tôle bac', 'Agglo', 'Brique creuse']);
    const cim = rowOf('Ciment CIMAF');
    expect(cim.textContent).toContain(`vendu 120${N}sacs en 30${N}j`);
    expect(cim.textContent).toContain(`≈${N}0${N}jour de ventes`);
    expect(cim.textContent).toContain('Sortie · FAC-0142');
    expect(cim.textContent).toContain(`il y a 2${N}j`);
    // A receipt names its delivery note, on one line, whole in its title
    const brq = rowOf('Brique creuse').querySelector<HTMLElement>('.stk-cell[title^="Entrée"]')!;
    expect(brq.textContent).toBe('Entrée · BL-0451');
    expect(brq.title).toBe('Entrée · BL-0451');
    expect(rowOf('Tôle bac').textContent).toContain(`12${N}feuilles`);
    expect(rowOf('Agglo').textContent).toContain('sans vente récente');
    expect(cim.querySelector('.stk-qty')!.className).toContain('out');
    expect(rowOf('Tôle bac').querySelector('.stk-qty')!.className).toContain('low');
  });

  it('offers Entrée, Corriger and Mouvements on each row', async () => {
    await render();
    const bar = rowOf('Tôle bac').querySelector('[role="group"]')!;
    expect(Array.from(bar.querySelectorAll('button')).map(b => b.getAttribute('aria-label'))).toEqual(['Entrée de marchandise', 'Corriger le stock', 'Mouvements']);
    await act(async () => { button('Mouvements', bar).click(); });
    expect($('[data-panel]').getAttribute('data-panel')).toBe('history');
  });

  it('records an entry in a dialog, confirms it in the row, and « Annuler » writes the inverse movement', async () => {
    await render();
    await act(async () => { button('Entrée de marchandise', rowOf('Ciment CIMAF')).click(); });
    expect($('.inv-modal-title').textContent).toBe('Entrée de marchandise');
    type($('[data-stock-qty]') as HTMLInputElement, '200');
    await act(async () => { $<HTMLButtonElement>('button[type="submit"]').click(); });
    expect(added[0]).toMatchObject({ productId: 'cim', kind: 'receipt', qty: 200 });
    expect(document.querySelector('.inv-modal')).toBeNull();
    expect(reload).toHaveBeenCalled();
    // The row stays in its group with the green line until it goes
    const line = $('.stk-confirm .confirm-line');
    expect(line.textContent).toContain(`Entrée enregistrée${N}: +200${N}sacs · Ciment CIMAF · stock 0 → 200`);
    expect(line.textContent).toContain(`passe dans «${N}En stock${N}»`);
    await act(async () => { button('Annuler', line).click(); });
    expect(added[1]).toEqual({ productId: 'cim', kind: 'correction', qty: -200, reason: 'Annulation', note: 'entrée annulée' });
    expect(document.querySelector('.stk-confirm')).toBeNull();
  });
});
