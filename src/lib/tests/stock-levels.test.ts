import { beforeEach, describe, expect, it, vi } from 'vitest';

// fetchStockLevels: every page of product_stock, with the reference of the last movement.

const result: { data: unknown; error: unknown } = { data: [], error: null };
const chain = {
  select: vi.fn(() => chain), eq: vi.fn(() => chain), order: vi.fn(() => chain),
  range: vi.fn(async () => result),
};
const from = vi.fn((table: string) => (void table, chain));
vi.mock('@/lib/supabase', () => ({ supabase: { from: (t: string) => from(t) } }));

import { fetchStockLevels } from '@/lib/api/stock';

beforeEach(() => { vi.clearAllMocks(); result.data = []; result.error = null; });

describe('fetchStockLevels', () => {
  it('reads product_stock and keeps the last movement and its reference', async () => {
    result.data = [
      { product_id: 'brq', qty: '2400', last_at: '2026-12-05T08:00:00+00:00', last_kind: 'receipt', last_invoice_id: null, last_credit_note_id: null, last_reference: ' BL-0451 ' },
      { product_id: 'cim', qty: -3, last_at: '2026-12-06T08:00:00+00:00', last_kind: 'sale', last_invoice_id: 'F7', last_credit_note_id: null, last_reference: null },
      { product_id: 'sab', qty: 28, last_at: '2026-12-06T09:00:00+00:00', last_kind: 'correction', last_reference: '  ' },
    ];
    const levels = await fetchStockLevels('org');
    expect(from).toHaveBeenCalledWith('product_stock');
    expect(chain.eq).toHaveBeenCalledWith('org_id', 'org');
    expect(levels.brq).toEqual({ qty: 2400, lastAt: '2026-12-05T08:00:00+00:00', lastKind: 'receipt', lastInvoiceId: undefined, lastCreditNoteId: undefined, lastReference: 'BL-0451' });
    expect(levels.cim.lastInvoiceId).toBe('F7');
    expect(levels.cim.lastReference).toBeUndefined();
    expect(levels.sab.lastReference).toBeUndefined();
  });
  it('reads a database without the column (before the migration): no reference', async () => {
    result.data = [{ product_id: 'brq', qty: 10, last_at: '2026-12-05T08:00:00+00:00', last_kind: 'receipt' }];
    expect((await fetchStockLevels('org')).brq.lastReference).toBeUndefined();
  });
  it('fails on a database error', async () => {
    result.error = new Error('boom');
    await expect(fetchStockLevels('org')).rejects.toThrow('boom');
  });
});

describe('fetchStockLevels in demo mode', () => {
  it('gives the reference of the last movement, and drops it when a later one has none', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_MOCK_AUTH', 'true');
    try {
      const api = await import('@/lib/api/stock');
      const before = await api.fetchStockLevels('org');
      // The Samsung's last movement is a receipt with its delivery note
      expect(before['14']).toMatchObject({ lastKind: 'receipt', lastReference: 'BL-0451' });
      // The ciment's last one is a sale: no stale reference
      expect(before['10'].lastReference).toBeUndefined();
      await api.addStockMovement('org', { productId: '10', qty: 10, kind: 'receipt', supplier: 'CIMAF', reference: ' BL-0460 ' });
      expect((await api.fetchStockLevels('org'))['10']).toMatchObject({ lastKind: 'receipt', lastReference: 'BL-0460' });
      await api.addStockMovement('org', { productId: '10', qty: -1, kind: 'correction', reason: 'Casse' });
      expect((await api.fetchStockLevels('org'))['10'].lastReference).toBeUndefined();
      expect(from).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
