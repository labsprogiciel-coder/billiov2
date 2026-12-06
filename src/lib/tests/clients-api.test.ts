import { beforeEach, describe, expect, it, vi } from 'vitest';

// updateClient: an update the database refuses through RLS (it matches no row) is an error, never a silent success.

const result: { data: unknown; error: unknown } = { data: [], error: null };
const chain = {
  update: vi.fn(() => chain), eq: vi.fn(() => chain), select: vi.fn(async () => result),
};
vi.mock('@/lib/supabase', () => ({ supabase: { from: () => chain } }));

import { updateClient } from '@/lib/api/clients';

beforeEach(() => { vi.clearAllMocks(); result.data = []; result.error = null; });

describe('updateClient', () => {
  it('fails when no row was updated (a client the user may not edit)', async () => {
    await expect(updateClient('org', 'KB', { ifu: '00012345B' })).rejects.toThrow('client_not_updated');
    expect(chain.update).toHaveBeenCalledWith({ ifu: '00012345B' });
  });

  it('succeeds when the row was updated', async () => {
    result.data = [{ code: 'KB' }];
    await expect(updateClient('org', 'KB', { rccm: 'BF-OUA-2019-B-1234' })).resolves.toBeUndefined();
  });
});
