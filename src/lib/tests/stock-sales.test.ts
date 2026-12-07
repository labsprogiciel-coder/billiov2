import { beforeEach, describe, expect, it, vi } from 'vitest';

// fetchRecentSales: one query on the sales of the last 30 days, sold quantities positive.

const result: { data: unknown; error: unknown } = { data: [], error: null };
const chain = {
  select: vi.fn(() => chain), eq: vi.fn(() => chain), gte: vi.fn(() => chain), order: vi.fn(() => chain),
  range: vi.fn(async () => result),
};
const from = vi.fn((table: string) => (void table, chain));
vi.mock('@/lib/supabase', () => ({ supabase: { from: (t: string) => from(t) } }));

import { fetchRecentSales } from '@/lib/api/stock';
import { daysOfStockLeft } from '@/lib/stock';

beforeEach(() => { vi.clearAllMocks(); result.data = []; result.error = null; });

describe('fetchRecentSales', () => {
  it('sums the sales and keeps the latest sale of each product', async () => {
    result.data = [
      { product_id: 'p1', qty: -3, created_at: '2026-12-01T08:00:00+00:00' },
      { product_id: 'p1', qty: -2, created_at: '2026-12-05T08:00:00+00:00' },
      { product_id: 'p2', qty: '-1.5', created_at: '2026-11-20T08:00:00+00:00' },
    ];
    const { sold, lastSaleAt } = await fetchRecentSales('org', new Date('2026-12-07T10:00:00Z'));
    expect([...sold]).toEqual([['p1', 5], ['p2', 1.5]]);
    expect(lastSaleAt.get('p1')).toBe('2026-12-05T08:00:00+00:00');
    expect(lastSaleAt.get('p2')).toBe('2026-11-20T08:00:00+00:00');
    expect(from).toHaveBeenCalledWith('stock_movements');
    expect(chain.select).toHaveBeenCalledWith('product_id, qty, created_at');
    expect(chain.eq).toHaveBeenCalledWith('org_id', 'org');
    expect(chain.eq).toHaveBeenCalledWith('kind', 'sale');
    expect(chain.gte).toHaveBeenCalledWith('created_at', '2026-11-07T10:00:00.000Z');
    expect(chain.range).toHaveBeenCalledTimes(1);
  });
  it('fails on a database error', async () => {
    result.error = new Error('boom');
    await expect(fetchRecentSales('org')).rejects.toThrow('boom');
  });
});

describe('daysOfStockLeft', () => {
  it('lasts at the pace of the last 30 days, in whole days', () => {
    expect(daysOfStockLeft(10, 30)).toBe(10);
    expect(daysOfStockLeft(10, 7)).toBe(42);
    expect(daysOfStockLeft(1, 60)).toBe(0);
  });
  it('is null when nothing sold, 0 when out of stock', () => {
    expect(daysOfStockLeft(10, 0)).toBeNull();
    expect(daysOfStockLeft(10, undefined)).toBeNull();
    expect(daysOfStockLeft(0, 30)).toBe(0);
    expect(daysOfStockLeft(-2, 0)).toBe(0);
  });
});
