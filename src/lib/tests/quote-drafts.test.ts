import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }));

import { saveQuoteDraft } from '@/lib/api/quote-drafts';
import { QuoteLockedError } from '@/lib/api/quotes';

const fields = { client: 'TK', subject: ' Audit ', issued: '2026-11-15', valid: '2026-11-29', discountPct: 5, amount: 1000, notes: null, paymentTerms: ' 50 % à la commande ', deliveryTerms: ' ' };
const lines = [
  { id: 'l', desc: 'Audit', detail: ' Sur site ', unit: 'jour', qty: 1, price: 1000, productId: 'P1', taxGroup: 'B' as const },
  // Untouched blank row: not saved
  { id: 'e', desc: '', unit: 'unité', qty: 1, price: 0 },
];
const stored = (over: Record<string, unknown> = {}) => ({ id: 'QUO-1', subject: 'Audit', client_code: 'TK', issued_at: '2026-11-15', valid_until: '2026-11-29', amount: 1000, status: 'sent', discount_pct: 5, notes: null, owner_id: 'u1', owner_name: 'Awa', ...over });

beforeEach(() => { rpc.mockReset(); });

describe('saveQuoteDraft', () => {
  it('saves an existing quote and its lines in one call, and keeps its status', async () => {
    rpc.mockResolvedValue({ data: stored(), error: null });
    const q = await saveQuoteDraft('org', { id: 'QUO-1', status: 'sent', fields, lines });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('save_quote_draft', {
      p_org_id: 'org', p_id: 'QUO-1', p_create: false,
      p_fields: { subject: 'Audit', client_code: 'TK', issued_at: '2026-11-15', valid_until: '2026-11-29', amount: 1000, discount_pct: 5, notes: null, payment_terms: '50 % à la commande', delivery_terms: null },
      p_lines: [{ description: 'Audit', detail: 'Sur site', unit: 'jour', qty: 1, price: 1000, product_id: 'P1', tax_group: 'B', serials: null }],
    });
    expect(q).toMatchObject({ id: 'QUO-1', status: 'sent', subject: 'Audit', amount: 1000, ownerName: 'Awa' });
  });

  it('creates a new quote with its lines in one call, under the next number', async () => {
    rpc.mockImplementation(async (fn: string) => fn === 'next_quote_number' ? { data: 7, error: null } : { data: stored({ id: 'QUO-0007', status: 'draft' }), error: null });
    const q = await saveQuoteDraft('org', { fields, lines });
    const save = rpc.mock.calls.find(c => c[0] === 'save_quote_draft')!;
    expect(save[1]).toMatchObject({ p_id: 'QUO-0007', p_create: true });
    expect(q).toMatchObject({ id: 'QUO-0007', status: 'draft' });
  });

  it('says so when the quote was invoiced meanwhile: nothing was written', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'quote_locked', hint: 'quote_locked' } });
    await expect(saveQuoteDraft('org', { id: 'QUO-1', fields, lines })).rejects.toBeInstanceOf(QuoteLockedError);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('passes any other failure on', async () => {
    const error = { message: 'permission denied', code: '42501' };
    rpc.mockResolvedValue({ data: null, error });
    await expect(saveQuoteDraft('org', { id: 'QUO-1', fields, lines })).rejects.toBe(error);
  });
});
