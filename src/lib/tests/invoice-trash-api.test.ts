import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The trash of draft invoices, as the app calls it: trash_invoice_draft and restore_invoice_draft
// (20261218_invoice_draft_trash.sql), their errors passed on as they are, and demo mode in memory.

const sb = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), single: vi.fn(), eqs: [] as unknown[][] }));
vi.mock('@/lib/supabase', () => {
  const q = { select: () => q, eq: (...a: unknown[]) => { sb.eqs.push(a); return q; }, maybeSingle: () => sb.single() };
  sb.from.mockImplementation(() => q);
  return { supabase: { rpc: sb.rpc, from: sb.from } };
});

import type { Invoice } from '@/lib/schemas';

const draft = { id: 'BR-1', subject: 'Audit', client: 'KAB', issued: '2026-12-01', due: '2026-12-15', amount: 1000, status: 'draft', discountPct: 0 } as Invoice;
const ROW = { id: 'BR-1', org_id: 'org', client_code: 'KAB', subject: 'Audit', issued_at: '2026-12-01', due_at: '2026-12-15', amount: 1000, status: 'draft' };

beforeEach(() => { sb.rpc.mockReset(); sb.single.mockReset(); sb.eqs = []; });
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('with the database', () => {
  it('puts a draft in the trash by its id', async () => {
    const { trashInvoiceDraft } = await import('@/lib/api/invoices');
    sb.rpc.mockResolvedValue({ data: { ...ROW, deleted_at: '2026-12-08T10:00:00Z' }, error: null });
    await expect(trashInvoiceDraft('org', draft)).resolves.toEqual({ deletedAt: '2026-12-08T10:00:00Z' });
    expect(sb.rpc).toHaveBeenCalledWith('trash_invoice_draft', { p_org_id: 'org', p_invoice_id: 'BR-1' });
  });
  it('passes the database’s refusal on as it is', async () => {
    const { trashInvoiceDraft } = await import('@/lib/api/invoices');
    const refusal = { code: 'BL002', message: 'issued_invoice_locked' };
    sb.rpc.mockResolvedValue({ data: null, error: refusal });
    await expect(trashInvoiceDraft('org', draft)).rejects.toBe(refusal);
  });
  it('does not take an answer of another organisation, or a row still live, for a trash', async () => {
    const { trashInvoiceDraft } = await import('@/lib/api/invoices');
    sb.rpc.mockResolvedValue({ data: { ...ROW, org_id: 'other', deleted_at: '2026-12-08T10:00:00Z' }, error: null });
    await expect(trashInvoiceDraft('org', draft)).rejects.toThrow('invoice_not_trashed');
    sb.rpc.mockResolvedValue({ data: ROW, error: null });
    await expect(trashInvoiceDraft('org', draft)).rejects.toThrow('invoice_not_trashed');
  });
  it('takes a draft back and returns it as the app reads invoices', async () => {
    const { restoreInvoiceDraft } = await import('@/lib/api/invoices');
    sb.rpc.mockResolvedValue({ data: [{ ...ROW, deleted_at: null }], error: null });
    await expect(restoreInvoiceDraft('org', 'BR-1')).resolves.toMatchObject({ id: 'BR-1', client: 'KAB', status: 'draft', amount: 1000 });
    expect(sb.rpc).toHaveBeenCalledWith('restore_invoice_draft', { p_org_id: 'org', p_invoice_id: 'BR-1' });
    sb.rpc.mockResolvedValue({ data: null, error: { code: 'P0002', message: 'invoice_not_found' } });
    await expect(restoreInvoiceDraft('org', 'BR-1')).rejects.toMatchObject({ code: 'P0002' });
  });
});

describe('reading one invoice again (a draft taken back elsewhere)', () => {
  it('reads it as RLS lets the caller, or says it is not there', async () => {
    const { fetchInvoice } = await import('@/lib/api/invoices');
    sb.single.mockResolvedValue({ data: ROW, error: null });
    await expect(fetchInvoice('org', 'BR-1')).resolves.toMatchObject({ id: 'BR-1', client: 'KAB', status: 'draft' });
    expect(sb.from).toHaveBeenCalledWith('invoices');
    expect(sb.eqs).toEqual([['org_id', 'org'], ['id', 'BR-1']]);
    sb.single.mockResolvedValue({ data: null, error: null });
    await expect(fetchInvoice('org', 'BR-1')).resolves.toBeNull();
    const refusal = { code: '42501', message: 'denied' };
    sb.single.mockResolvedValue({ data: null, error: refusal });
    await expect(fetchInvoice('org', 'BR-1')).rejects.toBe(refusal);
  });
});

describe('demo mode', () => {
  beforeEach(() => { vi.stubEnv('VITE_MOCK_AUTH', 'true'); });

  it('keeps the trash in memory: hidden from the list, taken back once', async () => {
    const { INITIAL_INVOICES } = await import('@/data');
    const { fetchInvoices, restoreInvoiceDraft, trashInvoiceDraft } = await import('@/lib/api/invoices');
    const seeded = INITIAL_INVOICES.find(i => i.status === 'draft') ?? draft;
    await trashInvoiceDraft('org', seeded);
    expect((await fetchInvoices('org')).some(i => i.id === seeded.id)).toBe(false);
    const { fetchInvoice } = await import('@/lib/api/invoices');
    await expect(fetchInvoice('org', seeded.id)).resolves.toBeNull();
    await expect(restoreInvoiceDraft('org', seeded.id)).resolves.toMatchObject({ id: seeded.id, status: 'draft' });
    await expect(fetchInvoice('org', seeded.id)).resolves.toMatchObject({ id: seeded.id });
    await expect(restoreInvoiceDraft('org', seeded.id)).rejects.toMatchObject({ code: 'P0002' });
    expect(sb.rpc).not.toHaveBeenCalled();
  });
  it('refuses an issued invoice', async () => {
    const { trashInvoiceDraft } = await import('@/lib/api/invoices');
    await expect(trashInvoiceDraft('org', { ...draft, status: 'pending', number: 'FACT-2026-0001' })).rejects.toMatchObject({ code: 'BL002' });
  });
});
