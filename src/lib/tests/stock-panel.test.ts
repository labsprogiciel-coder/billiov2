// @vitest-environment jsdom
// The Stock page's side panel: an ordinary product shows its movements only (its receipt and
// correction open StockMoveDialog from the row, with « Annuler »); a product followed by serial
// number keeps its Entrée and Unités tabs.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '@/lib/schemas';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const showToast = vi.fn();
vi.mock('@/context/AppContext', () => ({ useApp: () => ({ orgId: 'org', invoices: [], clientsMap: {}, showToast }) }));
vi.mock('@/lib/api/stock', () => ({
  MOVEMENTS_LIMIT: 200,
  fetchProductMovements: vi.fn(async (_o: string, id: string) => [{ id: 'm0', productId: id, qty: 12, kind: 'opening', movedAt: '', createdAt: '2026-06-01T10:00:00Z' }]),
  fetchStockLevels: vi.fn(async () => ({})),
  fetchUnits: vi.fn(async () => []),
  fetchUnitHistory: vi.fn(async () => []),
  addStockMovement: vi.fn(),
  addUnits: vi.fn(),
  stockError: () => null,
}));

import StockPanel, { type StockPanelMode } from '@/components/products/StockPanel';

const good = (over: Partial<Product> = {}): Product =>
  ({ id: 'fer', name: 'Fer à béton', sku: 'FER-12', type: 'product', unit: 'barre', price: 1000, tax: 18, used: 0, ico: '', color: '', trackStock: true, ...over });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  showToast.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const render = async (product: Product, mode: StockPanelMode) => {
  await act(async () => root.render(h(MemoryRouter, null, h(StockPanel, {
    product, qty: 12, onUnit: () => {}, mode, writable: true, onMode: () => {}, onClose: () => {}, onSaved: () => {},
  }))));
};
const tabs = () => Array.from(document.querySelectorAll('[role="tab"]')).map(t => t.textContent);

describe('StockPanel', () => {
  it('shows an ordinary product its movements only, with no Entrée or Correction tab', async () => {
    await render(good(), 'history');
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(document.querySelector('.stk-moves')?.textContent).toContain('Stock de départ');
  });

  it('never shows an ordinary product a receipt form that would end on a toast', async () => {
    await render(good(), 'receipt');
    expect(tabs()).toEqual([]);
    expect(document.querySelector('#stk-received')).toBeNull();
    expect(document.querySelector('.panel-footer')).toBeNull();
    expect(document.querySelector('.stk-moves')).not.toBeNull();
  });

  it('keeps the Entrée and Unités tabs for a product followed by serial number', async () => {
    await render(good({ trackSerials: true, serialLabel: 'IMEI' }), 'receipt');
    expect(tabs()).toEqual(['Mouvements', 'Entrée', 'Unités']);
    expect(document.querySelector('#stk-serials')).not.toBeNull();
  });
});
