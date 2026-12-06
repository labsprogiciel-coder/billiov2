import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The app's side of the KYB reading (src/lib/api/client-documents.ts): the new columns, the call to the Worker, and
// an upload that never fails because the reading could not start.

const sb = vi.hoisted(() => {
  const single = vi.fn();
  const chain = { upsert: vi.fn(), select: vi.fn(), single };
  chain.upsert.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  return {
    chain, single,
    rpc: vi.fn(),
    from: vi.fn(() => chain),
    upload: vi.fn(async () => ({ error: null })),
    remove: vi.fn(async () => ({ error: null })),
  };
});
vi.mock('@/lib/supabase', () => ({
  supabase: { rpc: sb.rpc, from: sb.from, storage: { from: () => ({ upload: sb.upload, remove: sb.remove }) } },
}));
vi.mock('@/lib/api/worker-auth', () => ({ authHeaders: async () => ({ Authorization: 'Bearer t', 'X-Supabase-Apikey': 'anon' }) }));

import { KYB_FILE_CHANGED_MESSAGE, correctKybValue, dbToClientDocument, mockCleanKybValue, requestKybReading, uploadClientDocument } from '@/lib/api/client-documents';

const ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ROW = {
  id: ID, client_code: 'KB', doc_type: 'rib', file_path: 'org/KB/rib-x.pdf', file_name: 'rib.pdf', status: 'pending',
  read_status: 'read', read_at: '2026-12-06T10:00:00Z', read_error: null,
  read_values: { bank_name: 'Coris Bank', account_last4: '8901', junk: { a: 1 } },
  read_fields: { bank_name: { source: 'ocr', confidence: 0.93, p_null: 0.01 }, account_last4: { source: 'user', by_name: 'Awa', at: '2026-12-06T10:01:00Z' }, x: { source: 'forged' } },
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  sb.rpc.mockReset(); sb.single.mockReset();
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'read', values: {}, fields: {} })));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('dbToClientDocument', () => {
  it('maps the reading columns, keeping only well-formed values and metas', () => {
    const d = dbToClientDocument(ROW);
    expect(d).toMatchObject({ readStatus: 'read', readAt: '2026-12-06T10:00:00Z', readError: undefined });
    expect(d.readValues).toEqual({ bank_name: 'Coris Bank', account_last4: '8901' });
    expect(d.readFields).toEqual({
      bank_name: { source: 'ocr', confidence: 0.93, p_null: 0.01, by: null, by_name: null, at: null },
      account_last4: { source: 'user', confidence: null, p_null: null, by: null, by_name: 'Awa', at: '2026-12-06T10:01:00Z' },
    });
  });

  it('reads a row from before the reading existed as pending', () => {
    const old: Record<string, unknown> = { ...ROW };
    delete old.read_status; delete old.read_values; delete old.read_fields;
    expect(dbToClientDocument(old)).toMatchObject({ readStatus: 'pending', readValues: {}, readFields: {} });
    expect(dbToClientDocument({ ...ROW, read_status: 'weird' }).readStatus).toBe('pending');
  });
});

describe('requestKybReading', () => {
  it('calls the Worker with the session headers', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'to_check', values: { bank_name: 'Coris' }, fields: { bank_name: { source: 'ocr', confidence: 0.5 } } })));
    const r = await requestKybReading(ID);
    expect(fetchMock).toHaveBeenCalledWith(`/api/kyb/${ID}/read`, { method: 'POST', headers: { Authorization: 'Bearer t', 'X-Supabase-Apikey': 'anon' } });
    expect(r).toMatchObject({ status: 'to_check', values: { bank_name: 'Coris' } });
  });

  it('throws the Worker’s French message, or a generic one', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_configured', message: 'La lecture automatique n’est pas encore disponible.' }), { status: 503 }));
    await expect(requestKybReading(ID)).rejects.toThrow('La lecture automatique n’est pas encore disponible.');
    fetchMock.mockResolvedValueOnce(new Response('oops', { status: 502 }));
    await expect(requestKybReading(ID)).rejects.toThrow('La lecture du document a échoué. Réessayez dans quelques minutes.');
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await expect(requestKybReading(ID)).rejects.toThrow('Lecture automatique indisponible. Réessayez dans quelques minutes.');
  });
});

describe('uploadClientDocument', () => {
  const file = new File([new Uint8Array([37, 80, 68, 70])], 'rib.pdf', { type: 'application/pdf' });

  it('starts the reading of the new file, and succeeds even when the reading cannot start', async () => {
    sb.single.mockResolvedValue({ data: { ...ROW, read_status: 'pending', read_values: {}, read_fields: {} }, error: null });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_configured', message: 'x' }), { status: 503 }));
    const doc = await uploadClientDocument('org', { clientCode: 'KB', docType: 'rib', file });
    expect(doc).toMatchObject({ id: ID, readStatus: 'pending' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/api/kyb/${ID}/read`, expect.objectContaining({ method: 'POST' })));
    // the row the app writes never carries a reading
    const sent = sb.chain.upsert.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(Object.keys(sent).some(k => k.startsWith('read_'))).toBe(false);

    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await expect(uploadClientDocument('org', { clientCode: 'KB', docType: 'rib', file })).resolves.toMatchObject({ id: ID });
  });

  it('does not ask the Worker to read a kind of document that is never read', async () => {
    sb.single.mockResolvedValue({ data: { ...ROW, doc_type: 'autre', read_status: 'pending', read_values: {}, read_fields: {} }, error: null });
    await uploadClientDocument('org', { clientCode: 'KB', docType: 'autre', file });
    await new Promise(r => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('mockCleanKybValue', () => {
  it('stores and refuses what the database does (kyb_clean_value)', () => {
    expect(mockCleanKybValue('capital', '1000000')).toBe(1000000);
    expect(mockCleanKybValue('capital', '1 000 000')).toBeUndefined();
    expect(mockCleanKybValue('registered_on', '2019-03-12')).toBe('2019-03-12');
    expect(mockCleanKybValue('registered_on', '12/03/2019')).toBeUndefined();
    expect(mockCleanKybValue('registered_on', '2026-02-30')).toBeUndefined();
    expect(mockCleanKybValue('account_last4', '012345678901')).toBeUndefined();
    expect(mockCleanKybValue('account_last4', '8901')).toBe('8901');
    expect(mockCleanKybValue('ifu_number', '0012 3456 x')).toBe('00123456X');
    expect(mockCleanKybValue('siege', '  Ouaga   2000 ')).toBe('Ouaga 2000');
    expect(mockCleanKybValue('siege', '   ')).toBeNull();
    expect(mockCleanKybValue('bank_name', 'Coris Bank 012345678901')).toBeUndefined();
    expect(mockCleanKybValue('bank_name', 'Coris Bank 0123')).toBeUndefined();
    expect(mockCleanKybValue('bank_name', 'Coris Bank 01  23')).toBeUndefined();
    expect(mockCleanKybValue('bank_name', 'Coris Bank 01/23')).toBeUndefined();
    expect(mockCleanKybValue('bank_name', ' Coris Bank ')).toBe('Coris Bank');
    expect(mockCleanKybValue('bank_name', 'Banque 2')).toBe('Banque 2');
  });
});

describe('correctKybValue', () => {
  it('asks the database to stamp the correction', async () => {
    sb.rpc.mockResolvedValueOnce({ data: ROW, error: null });
    const d = await correctKybValue(ID, 'account_last4', '8901', 'org/KB/rib-x.pdf');
    expect(sb.rpc).toHaveBeenCalledWith('correct_kyb_value', { p_id: ID, p_key: 'account_last4', p_value: '8901', p_file_path: 'org/KB/rib-x.pdf' });
    expect(d.readValues.account_last4).toBe('8901');
  });

  it('explains a refused value in French', async () => {
    sb.rpc.mockResolvedValueOnce({ data: null, error: { message: 'kyb_invalid_value' } });
    await expect(correctKybValue(ID, 'account_last4', '0123456789', 'p')).rejects.toThrow('Indiquez seulement les 4 derniers chiffres du compte.');
    sb.rpc.mockResolvedValueOnce({ data: null, error: { message: 'kyb_invalid_value' } });
    await expect(correctKybValue(ID, 'bank_name', 'Coris 0123 4567 8901', 'p')).rejects.toThrow('Indiquez seulement le nom de la banque, sans numéro de compte.');
    sb.rpc.mockResolvedValueOnce({ data: null, error: { message: 'kyb_not_allowed' } });
    await expect(correctKybValue(ID, 'bank_name', 'X', 'p')).rejects.toThrow('Vous ne pouvez pas modifier ce document.');
    sb.rpc.mockResolvedValueOnce({ data: null, error: { message: 'kyb_file_changed' } });
    await expect(correctKybValue(ID, 'bank_name', 'X', 'p')).rejects.toThrow(KYB_FILE_CHANGED_MESSAGE);
    sb.rpc.mockResolvedValueOnce({ data: null, error: { code: '55000', message: 'kyb_reading_in_progress' } });
    await expect(correctKybValue(ID, 'bank_name', 'X', 'p')).rejects.toThrow('Lecture en cours : réessayez dans un instant.');
  });
});
