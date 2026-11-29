import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }));

import { DraftIssuedError, saveInvoiceDraft } from '@/lib/api/invoice-drafts';

const fields = { client: 'TK', subject: '', issued: '2026-11-15', due: '2026-11-29', discountPct: 0, amount: 386180, notes: null, deliveryTerms: 'Sous 8 jours' };
const lines = [
  { id: 'a', desc: 'Ordinateur HP', unit: 'unité', qty: 1, price: 385000, productId: 'HP', serials: ['5CD1'] },
  { id: 'e', desc: '', unit: 'unité', qty: 1, price: 0 },
];
const stored = (id: string) => ({ id, subject: 'Facture sans titre', client_code: 'TK', issued_at: '2026-11-15', due_at: '2026-11-29', amount: 386180, status: 'draft', discount_pct: 0, owner_id: 'u1', owner_name: 'Awa' });

beforeEach(() => { rpc.mockReset(); });

describe('saveInvoiceDraft', () => {
  it('creates a draft and its lines in one call, with the units of each line', async () => {
    rpc.mockImplementation(async (_fn: string, args: { p_id: string }) => ({ data: stored(args.p_id), error: null }));
    const inv = await saveInvoiceDraft('org', { fields, lines, ownerId: 'u2' });
    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe('save_invoice_draft');
    expect(args).toMatchObject({
      p_org_id: 'org', p_create: true,
      p_fields: { subject: 'Facture sans titre', client_code: 'TK', issued_at: '2026-11-15', due_at: '2026-11-29', amount: 386180, discount_pct: 0, notes: null, payment_terms: null, delivery_terms: 'Sous 8 jours', owner_id: 'u2' },
      p_lines: [{ description: 'Ordinateur HP', detail: null, unit: 'unité', qty: 1, price: 385000, product_id: 'HP', tax_group: null, serials: ['5CD1'] }],
    });
    expect(inv).toMatchObject({ id: args.p_id, status: 'draft', subject: 'Facture sans titre', ownerId: 'u1', ownerName: 'Awa' });
  });

  it('updates a draft in one call, without naming an owner', async () => {
    rpc.mockResolvedValue({ data: stored('BR-1'), error: null });
    await saveInvoiceDraft('org', { id: 'BR-1', fields, lines, ownerId: 'u2' });
    expect(rpc).toHaveBeenCalledTimes(1);
    const args = rpc.mock.calls[0][1];
    expect(args).toMatchObject({ p_id: 'BR-1', p_create: false });
    expect(args.p_fields).not.toHaveProperty('owner_id');
  });

  it('says so when the invoice was issued meanwhile: nothing was written', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'not_a_draft', hint: 'not_a_draft' } });
    const err = await saveInvoiceDraft('org', { id: 'BR-1', fields, lines }).catch(e => e);
    expect(err).toBeInstanceOf(DraftIssuedError);
    expect((err as DraftIssuedError).invoiceId).toBe('BR-1');
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('passes any other failure on', async () => {
    const error = { message: 'boom', hint: 'not_found' };
    rpc.mockResolvedValue({ data: null, error });
    await expect(saveInvoiceDraft('org', { id: 'BR-1', fields, lines })).rejects.toBe(error);
  });
});
