import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { handleKyb, kybClairicFields, kybClairicRequest, parseKybReading, toCapital, type KybEnv } from '../../../worker/kyb';
import type { AiRunner } from '../../../worker/documents';
import { KYB_READ_DOC_TYPES, kybReadingStatus } from '../../../worker/kyb-rules';

// POST /api/kyb/:id/read, the automatic reading of a client's KYB document.

const ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ROW = {
  id: ID, org_id: 'org-1', doc_type: 'rccm', file_path: `org-1/KB/rccm-${ID}.pdf`,
  read_status: 'pending', read_at: null, read_values: {}, read_fields: {},
};
const answer = (value: unknown, confidence = 0.95, p_null = 0.01) => ({ value, confidence, p_null });
const RCCM = {
  answers: {
    denomination: answer('KOSSI BTP'),
    forme_juridique: answer('Société à responsabilité limitée'),
    rccm_number: answer('bf oua 2019 b 1234'),
    registered_on: answer('12/03/2019'),
    siege: answer('Ouaga 2000,  secteur 15'),
  },
};
const FULL_ACCOUNT = '012345678901';
const IBAN = 'BF42 BF042 01001 012345678901 23';

let calls: { url: string; method: string; body: unknown; headers: Record<string, string> }[];
let row: unknown;
let mayRead: boolean;
let startError: string | null;
let finishError: string | null;
let claimOut: (() => unknown) | null;
let finishOut: unknown;
let fileStatus: number;
let fileBytes: Uint8Array<ArrayBuffer>;
let fileType: string;
let fileLength: string | null;
let fileRead: boolean;
let aiOutput: () => unknown;
let run: Mock<AiRunner['run']>;
let env: KybEnv;
let logged: unknown[][];

beforeEach(() => {
  calls = []; row = ROW; aiOutput = () => RCCM; mayRead = true; startError = null; finishError = null;
  claimOut = null; finishOut = null;
  fileStatus = 200; fileBytes = new Uint8Array([37, 80, 68, 70, 1, 2]); fileType = 'application/pdf'; fileLength = null; fileRead = false;
  run = vi.fn<AiRunner['run']>(async () => aiOutput());
  env = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', AI: { run } };
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { logged.push(args); });
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { logged.push(args); });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null, headers });
    const u = new URL(String(input));
    if (u.host !== 'db.test') throw new Error(`unexpected ${input}`);
    if (u.pathname === '/rest/v1/client_documents') return row ? new Response(JSON.stringify(row)) : new Response('{"code":"PGRST116"}', { status: 406 });
    if (u.pathname.startsWith('/storage/v1/object/authenticated/kyb/')) {
      if (fileStatus !== 200) return new Response('{"error":"not_found"}', { status: fileStatus });
      const bytes = fileBytes;
      const body = new ReadableStream<Uint8Array>({
        pull(c) { fileRead = true; c.enqueue(bytes); c.close(); },
      }, { highWaterMark: 0 });
      return new Response(body, { headers: { 'Content-Type': fileType, ...(fileLength ? { 'Content-Length': fileLength } : {}) } });
    }
    if (u.pathname === '/rest/v1/rpc/can_request_kyb_reading') return new Response(JSON.stringify(mayRead));
    if (u.pathname === '/rest/v1/rpc/apply_kyb_reading') {
      const status = (JSON.parse(String(init!.body)) as { p_status: string }).p_status;
      if (status === 'reading' && startError) return new Response(startError, { status: 400 });
      if (status !== 'reading' && finishError) return new Response(finishError, { status: 400 });
      // the row's values under the lock: by default, those of the row read before
      const r = row as { read_values?: unknown; read_fields?: unknown };
      const out = status === 'reading' ? (claimOut ? claimOut() : { values: r.read_values, fields: r.read_fields }) : finishOut;
      return new Response(JSON.stringify(out));
    }
    throw new Error(`unexpected ${input}`);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const USER = { Authorization: 'Bearer user-token', 'X-Supabase-Apikey': 'anon-key' };
const call = (init: RequestInit = { method: 'POST', headers: USER }, path = `/api/kyb/${ID}/read`) => {
  const req = new Request(`https://billio.test${path}`, init);
  return handleKyb(req, env, new URL(req.url));
};
const rpcs = () => calls.filter((c) => c.url.endsWith('/rpc/apply_kyb_reading'));
const statuses = () => rpcs().map((c) => (c.body as { p_status: string }).p_status);
type Body = { status: string; values: Record<string, unknown>; fields: Record<string, unknown>; message?: string };

describe('/api/kyb/:id/read', () => {
  it('ignores other paths, and refuses other methods', async () => {
    expect(await call(undefined, '/api/kyb/abc/read')).toBeNull();
    expect(await call(undefined, `/api/documents/${ID}/read`)).toBeNull();
    expect((await call({ method: 'GET', headers: USER }))!.status).toBe(405);
  });

  it('answers 503 without the AI binding or the service key', async () => {
    env = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service' };
    const r = await call();
    expect(r!.status).toBe(503);
    expect((await r!.json() as { error: string }).error).toBe('not_configured');
    env = { SUPABASE_URL: 'https://db.test', AI: { run } };
    expect((await call())!.status).toBe(503);
    expect(calls).toHaveLength(0);
  });

  it('refuses a request without a session before any upstream call', async () => {
    expect((await call({ method: 'POST' }))!.status).toBe(401);
    expect((await call({ method: 'POST', headers: { Authorization: 'Bearer x' } }))!.status).toBe(401);
    expect((await call({ method: 'POST', headers: { 'X-Supabase-Apikey': 'anon-key' } }))!.status).toBe(401);
    expect(calls).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('answers 404 for a document RLS hides, and never calls the model', async () => {
    row = null;
    expect((await call())!.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
    expect(rpcs()).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.authorization).toBe('Bearer user-token');
  });

  it('refuses a user who may only read the document (an observer), without calling the model', async () => {
    mayRead = false;
    const r = await call();
    expect(r!.status).toBe(403);
    expect(run).not.toHaveBeenCalled();
    expect(rpcs()).toHaveLength(0);
  });

  it('refuses a type of document that is not read', async () => {
    row = { ...ROW, doc_type: 'autre' };
    expect((await call())!.status).toBe(422);
    expect(rpcs()).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a document already read or being read, unless its reading is stuck', async () => {
    for (const read_status of ['read', 'to_check']) {
      row = { ...ROW, read_status };
      expect((await call())!.status).toBe(409);
    }
    row = { ...ROW, read_status: 'reading', read_at: new Date(Date.now() - 30_000).toISOString() };
    expect((await call())!.status).toBe(409);
    expect(run).not.toHaveBeenCalled();
    expect(rpcs()).toHaveLength(0);
    row = { ...ROW, read_status: 'reading', read_at: new Date(Date.now() - 4 * 60_000).toISOString() };
    expect((await call())!.status).toBe(200);
    for (const read_status of ['failed', 'unreadable']) {
      row = { ...ROW, read_status };
      expect((await call())!.status).toBe(200);
    }
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('answers 409 when another request started the reading first, or the file was just replaced', async () => {
    startError = '{"code":"55000","message":"kyb_not_rereadable"}';
    expect((await call())!.status).toBe(409);
    startError = '{"code":"55000","message":"kyb_file_changed"}';
    const r = await call();
    expect(r!.status).toBe(409);
    expect((await r!.json() as { error: string }).error).toBe('file_changed');
    expect(run).not.toHaveBeenCalled();
    expect(statuses()).toEqual(['reading', 'reading']);
  });

  it('marks a file too large, or of another type, failed without calling the model', async () => {
    fileBytes = new Uint8Array(11 * 1024 * 1024);
    let r = await call();
    expect(r!.status).toBe(422);
    expect(rpcs().at(-1)!.body).toMatchObject({ p_status: 'failed', p_error: 'too_large' });

    fileBytes = new Uint8Array(5 * 1024 * 1024);
    r = await call();
    expect(r!.status).toBe(422);
    expect((await r!.json() as { message: string }).message).toBe('Fichier trop lourd pour la lecture automatique (4 Mo max).');
    expect(rpcs().at(-1)!.body).toMatchObject({ p_status: 'failed', p_error: 'too_large_to_read' });

    fileBytes = new Uint8Array([1, 2, 3]); fileType = 'text/html';
    row = { ...ROW, file_path: 'org-1/KB/rccm.html' };
    r = await call();
    expect(r!.status).toBe(422);
    expect(rpcs().at(-1)!.body).toMatchObject({ p_status: 'failed', p_error: 'unsupported_type' });

    expect(run).not.toHaveBeenCalled();
    expect(statuses()).toEqual(['reading', 'failed', 'reading', 'failed', 'reading', 'failed']);
  });

  it('takes the type from the extension when storage does not say it', async () => {
    fileType = 'application/octet-stream';
    row = { ...ROW, file_path: 'org-1/KB/rccm-x.PNG' };
    expect((await call())!.status).toBe(200);
    expect((run.mock.calls[0]![1] as { images: string[] }).images[0]!.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('marks the reading failed when the file is gone', async () => {
    fileStatus = 404;
    expect((await call())!.status).toBe(404);
    expect(rpcs().map((c) => c.body)).toEqual([
      { p_id: ID, p_values: {}, p_fields: {}, p_status: 'reading', p_error: null, p_file_path: ROW.file_path },
      { p_id: ID, p_values: {}, p_fields: {}, p_status: 'failed', p_error: 'file_not_found', p_file_path: ROW.file_path },
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it('reads the row and the file as the user, and writes the result with the service role only', async () => {
    const r = await call();
    expect(r!.status).toBe(200);
    const body = await r!.json() as Body;
    expect(body.status).toBe('read');
    expect(body.values).toEqual({
      denomination: 'KOSSI BTP', forme_juridique: 'SARL', rccm_number: 'BF-OUA-2019-B-1234',
      registered_on: '2019-03-12', siege: 'Ouaga 2000, secteur 15',
    });
    expect(body.fields.denomination).toEqual({ source: 'ocr', confidence: 0.95, p_null: 0.01 });

    const rest = calls.find((c) => c.url.includes('/rest/v1/client_documents?'))!;
    expect(rest.url).toBe(`https://db.test/rest/v1/client_documents?id=eq.${ID}&select=id,org_id,doc_type,file_path,read_status,read_at,read_values,read_fields`);
    expect(rest.headers).toMatchObject({ authorization: 'Bearer user-token', apikey: 'anon-key', accept: 'application/vnd.pgrst.object+json' });
    const can = calls.find((c) => c.url.endsWith('/rpc/can_request_kyb_reading'))!;
    expect(can.headers).toMatchObject({ authorization: 'Bearer user-token', apikey: 'anon-key' });
    expect(can.body).toEqual({ p_id: ID });
    const storage = calls.find((c) => c.url.includes('/storage/'))!;
    expect(storage.url).toBe(`https://db.test/storage/v1/object/authenticated/kyb/org-1/KB/rccm-${ID}.pdf`);
    expect(storage.headers).toMatchObject({ authorization: 'Bearer user-token', apikey: 'anon-key' });

    // the service key goes to apply_kyb_reading and nowhere else
    for (const c of calls) {
      const isRpc = c.url === 'https://db.test/rest/v1/rpc/apply_kyb_reading';
      expect(c.headers.authorization === 'Bearer service').toBe(isRpc);
      expect(c.headers.apikey === 'service').toBe(isRpc);
    }
    expect(statuses()).toEqual(['reading', 'read']);
    expect(rpcs()[0]!.body).toEqual({ p_id: ID, p_values: {}, p_fields: {}, p_status: 'reading', p_error: null, p_file_path: ROW.file_path });
    expect(rpcs()[1]!.body).toMatchObject({ p_id: ID, p_values: body.values, p_fields: body.fields, p_status: 'read', p_error: null, p_file_path: ROW.file_path });

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toBe('@cf/cloudflare/clairic');
    const req = run.mock.calls[0]![1] as { documents: string[]; fields: Record<string, unknown> };
    expect(req.documents).toEqual([`data:application/pdf;base64,${btoa(String.fromCharCode(37, 80, 68, 70, 1, 2))}`]);
    expect(Object.keys(req.fields)).toEqual(['denomination', 'forme_juridique', 'rccm_number', 'registered_on', 'siege']);
    expect(JSON.stringify(body)).not.toContain('service');
    expect(logged).toEqual([]);
  });

  it('keeps only the last 4 digits of a bank account: never stored, answered nor logged whole', async () => {
    row = { ...ROW, doc_type: 'rib', file_path: 'org-1/KB/rib-1.png' };
    fileType = 'image/png';
    aiOutput = () => ({ answers: { bank_name: answer('Coris Bank International'), account_number: answer(IBAN) } });
    const r = await call();
    expect(r!.status).toBe(200);
    const text = await r!.text();
    const body = JSON.parse(text) as Body;
    expect(body.values).toEqual({ bank_name: 'Coris Bank International', account_last4: '8901' });
    expect(Object.keys((run.mock.calls[0]![1] as { fields: object }).fields)).toEqual(['bank_name', 'account_number']);

    const written = JSON.stringify(rpcs().map((c) => c.body));
    expect((rpcs()[1]!.body as { p_values: unknown }).p_values).toEqual({ bank_name: 'Coris Bank International', account_last4: '8901' });
    for (const secret of [FULL_ACCOUNT, IBAN, '45678901', '890123', '01001', 'BF042']) {
      expect(written).not.toContain(secret);
      expect(text).not.toContain(secret);
      expect(JSON.stringify(logged)).not.toContain(secret);
    }
    expect(text).not.toContain('account_number');

    // fewer than 4 digits read: nothing is kept
    row = { ...ROW, doc_type: 'rib', file_path: 'org-1/KB/rib-2.pdf' };
    aiOutput = () => ({ answers: { bank_name: answer('Coris Bank'), account_number: answer('n° 12') } });
    const r2 = await call();
    expect((await r2!.json() as Body).values.account_last4).toBeNull();

    // digits of the account in the bank's name (other than the last 4): cut out before anything is written
    row = { ...ROW, doc_type: 'rib', file_path: 'org-1/KB/rib-3.pdf' };
    aiOutput = () => ({ answers: { bank_name: answer('Coris Bank 0123'), account_number: answer(FULL_ACCOUNT) } });
    const r3 = await call();
    const text3 = await r3!.text();
    expect((JSON.parse(text3) as Body).values).toEqual({ bank_name: 'Coris Bank', account_last4: '8901' });
    expect(JSON.stringify(rpcs().map((c) => c.body))).not.toContain('0123');
    expect(text3).not.toContain('0123');
  });

  it('never logs a value read when the result cannot be saved', async () => {
    row = { ...ROW, doc_type: 'rib', file_path: 'org-1/KB/rib-1.pdf' };
    aiOutput = () => ({ answers: { bank_name: answer('Coris Bank International'), account_number: answer(FULL_ACCOUNT) } });
    finishError = '{"code":"XX000","message":"boom"}';
    const r = await call();
    expect(r!.status).toBe(502);
    expect(statuses()).toEqual(['reading', 'read', 'failed']);
    expect(JSON.stringify(logged)).not.toContain(FULL_ACCOUNT);
    expect(JSON.stringify(logged)).not.toContain('Coris');
    expect(JSON.stringify(logged)).toContain(ID);
  });

  it('never downloads a file announced larger than 10 MB', async () => {
    fileLength = String(50 * 1024 * 1024);
    const r = await call();
    expect(r!.status).toBe(422);
    expect(fileRead).toBe(false);
    expect(rpcs().at(-1)!.body).toMatchObject({ p_status: 'failed', p_error: 'too_large' });
    expect(run).not.toHaveBeenCalled();
  });

  it('answers 409 and never marks the row failed when this reading no longer owns it', async () => {
    // another reading took over, or this result was saved and only its answer was lost
    finishError = '{"code":"55000","message":"kyb_not_reading"}';
    const r = await call();
    expect(r!.status).toBe(409);
    expect((await r!.json() as { error: string }).error).toBe('superseded');
    expect(statuses()).toEqual(['reading', 'read']);
  });

  it('answers 409 without marking anything when the file was replaced during the reading', async () => {
    finishError = '{"code":"55000","message":"kyb_file_changed"}';
    const r = await call();
    expect(r!.status).toBe(409);
    expect(statuses()).toEqual(['reading', 'read']);
  });

  it('marks the reading failed and answers 502 when the model throws', async () => {
    run.mockRejectedValueOnce(new Error('model overloaded'));
    expect((await call())!.status).toBe(502);
    expect(rpcs().map((c) => c.body)).toEqual([
      { p_id: ID, p_values: {}, p_fields: {}, p_status: 'reading', p_error: null, p_file_path: ROW.file_path },
      { p_id: ID, p_values: {}, p_fields: {}, p_status: 'failed', p_error: 'model overloaded', p_file_path: ROW.file_path },
    ]);
  });

  it('marks the reading failed when the model answers something else', async () => {
    for (const out of ['not an answer', null, { answers: 'x' }, { result: 42 }]) {
      aiOutput = () => out;
      expect((await call())!.status).toBe(502);
    }
    expect(statuses()).toEqual(['reading', 'failed', 'reading', 'failed', 'reading', 'failed', 'reading', 'failed']);
    expect(rpcs().filter((c) => (c.body as { p_status: string }).p_status === 'failed').every((c) => (c.body as { p_error: string }).p_error === 'unexpected model output')).toBe(true);
  });

  it('asks for a check when a value is read with low confidence or fails a check', async () => {
    aiOutput = () => ({ answers: { ...RCCM.answers, denomination: answer('KOSSI BTP', 0.55) } });
    expect((await (await call())!.json() as Body).status).toBe('to_check');
    aiOutput = () => ({ answers: { ...RCCM.answers, registered_on: answer('2099-01-01') } });
    expect((await (await call())!.json() as Body).status).toBe('to_check');
    expect(statuses()).toEqual(['reading', 'to_check', 'reading', 'to_check']);
  });

  it('says « unreadable » when nothing was read', async () => {
    aiOutput = () => ({ answers: { denomination: answer(null, 0.2, 0.9), siege: answer('x', 0.3, 0.8) } });
    expect((await (await call())!.json() as Body).status).toBe('unreadable');
  });

  it('computes the status with the values the user corrected, which the reading keeps', async () => {
    const user = { source: 'user', confidence: null, p_null: null, by_name: 'Awa' };
    row = { ...ROW, read_status: 'failed', read_values: { denomination: 'KOSSI BTP SARL' }, read_fields: { denomination: user } };
    aiOutput = () => ({ answers: { ...RCCM.answers, denomination: answer('K0SSI', 0.2) } });
    const body = await (await call())!.json() as Body;
    expect(body.status).toBe('read');
    expect(body.values.denomination).toBe('KOSSI BTP SARL');
    expect(body.fields.denomination).toEqual(user);
    // every value read is still sent: protecting a user correction is the database function's job
    expect((rpcs()[1]!.body as { p_values: Record<string, unknown> }).p_values.denomination).toBe('K0SSI');
  });

  it('computes the status with the values the claim answers: a correction committed after the row was read', async () => {
    // the row read first has no correction; one is committed before the claim, which answers it
    const user = { source: 'user', confidence: null, p_null: null, by_name: 'Awa' };
    claimOut = () => ({ values: { denomination: 'KOSSI BTP SARL' }, fields: { denomination: user } });
    // the only value read with low confidence is the one the user corrected
    aiOutput = () => ({ answers: { ...RCCM.answers, denomination: answer('K0SSI', 0.2) } });
    const body = await (await call())!.json() as Body;
    expect(body.status).toBe('read');
    expect(body.values.denomination).toBe('KOSSI BTP SARL');
    expect(body.fields.denomination).toEqual(user);
    expect(rpcs()[1]!.body).toMatchObject({ p_status: 'read' });

    // without it (the row as read before), the same reading asks for a check
    claimOut = null;
    expect((await (await call())!.json() as Body).status).toBe('to_check');
  });

  it('answers the values as the final write stored them, with the status it computed', async () => {
    const stored = { values: { denomination: 'KOSSI BTP', siege: null }, fields: { denomination: { source: 'ocr', confidence: 0.95, p_null: 0.01 } } };
    finishOut = stored;
    const body = await (await call())!.json() as Body;
    expect(body).toEqual({ status: 'read', ...stored });
  });

  it('answers 409 superseded without writing when a correction ended a stuck reading', async () => {
    // the reading was stuck: a correction ended it ('failed', 'superseded'), so its late result is refused
    row = { ...ROW, read_status: 'reading', read_at: new Date(Date.now() - 4 * 60_000).toISOString() };
    finishError = '{"code":"55000","message":"kyb_not_reading","details":"failed"}';
    const r = await call();
    expect(r!.status).toBe(409);
    expect(await r!.json()).toMatchObject({ error: 'superseded' });
    expect(statuses()).toEqual(['reading', 'read']);
    expect(logged).toEqual([]);
  });

  it('writes its result and its failures for its own reading only (the read_at its claim answered)', async () => {
    const at = '2026-12-06T10:00:00.123456+00:00';
    claimOut = () => ({ values: {}, fields: {}, read_at: at });
    expect((await call())!.status).toBe(200);
    expect(rpcs()[0]!.body).not.toHaveProperty('p_reading_at');
    expect(rpcs()[1]!.body).toMatchObject({ p_status: 'read', p_reading_at: at });

    calls = [];
    aiOutput = () => { throw new Error('model overloaded'); };
    expect((await call())!.status).toBe(502);
    expect(rpcs()[1]!.body).toMatchObject({ p_status: 'failed', p_error: 'model overloaded', p_reading_at: at });
  });

  it('answers 409 superseded when a newer reading started after a correction ended this one', async () => {
    // the database refuses a result whose read_at is no longer the row's (kyb_not_reading, the row is 'reading' again)
    claimOut = () => ({ values: {}, fields: {}, read_at: '2026-12-06T10:00:00+00:00' });
    finishError = '{"code":"55000","message":"kyb_not_reading","details":"reading"}';
    const r = await call();
    expect(r!.status).toBe(409);
    expect(await r!.json()).toMatchObject({ error: 'superseded' });
    expect(statuses()).toEqual(['reading', 'read']);
    expect(logged).toEqual([]);
  });
});

// The keys Clairic's input schema allows for each field type; any other key is rejected.
const COMMON = ['type', 'instructions', 'nullable'];
const ALLOWED: Record<string, string[]> = {
  text: [...COMMON, 'knowledge', 'minLength', 'maxLength', 'pattern', 'enum'],
  number: [...COMMON, 'unit', 'integer', 'decimals', 'knowledge', 'source_only', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'enum'],
  date: [...COMMON, 'source_only', 'null_threshold'],
  enum: [...COMMON, 'enum'],
};

describe('kybClairicRequest', () => {
  it('only uses keys valid for each field type, for every type of document', () => {
    for (const docType of KYB_READ_DOC_TYPES) {
      for (const [name, spec] of Object.entries(kybClairicFields(docType))) {
        const allowed = ALLOWED[spec.type as string];
        expect(allowed, `${docType}.${name}: type ${String(spec.type)}`).toBeDefined();
        for (const key of Object.keys(spec)) expect(allowed, `${docType}.${name}.${key}`).toContain(key);
        expect(typeof spec.instructions).toBe('string');
        if (spec.source_only) expect(spec.knowledge ?? spec.null_threshold).toBeUndefined();
      }
    }
  });

  it('asks each type for its own values', () => {
    expect(Object.keys(kybClairicFields('statuts'))).toEqual(['capital', 'gerant']);
    expect(kybClairicFields('statuts').capital).toMatchObject({ type: 'number', integer: true, unit: 'XOF', source_only: true });
    expect(Object.keys(kybClairicFields('ifu'))).toEqual(['ifu_number', 'regime', 'division_fiscale']);
    expect(Object.keys(kybClairicFields('cnss'))).toEqual(['issued_on', 'valid_until']);
    expect(Object.keys(kybClairicFields('cnib-gerant'))).toEqual(['full_name', 'id_number', 'expires_on']);
    expect(kybClairicFields('cnib').expires_on).toMatchObject({ type: 'date', source_only: true });
  });

  it('embeds an image or a PDF as a data URL, with an empty state', () => {
    const img = kybClairicRequest('cnib', new Uint8Array([104, 105]), 'image/jpeg', '2026-12-06');
    expect(img).toMatchObject({ model: 'clairic', state: '', reference_date: '2026-12-06', images: ['data:image/jpeg;base64,aGk='] });
    expect(img.documents).toBeUndefined();
    const pdf = kybClairicRequest('rccm', new Uint8Array([37, 80, 68, 70]), 'application/pdf', '2026-12-06');
    expect(pdf.documents).toEqual(['data:application/pdf;base64,JVBERg==']);
  });
});

describe('toCapital', () => {
  it('reads the capital however it is printed', () => {
    expect(toCapital(1000000)).toBe(1000000);
    expect(toCapital('1.000.000,00 F')).toBe(1000000);
    expect(toCapital('1 000 000 francs CFA')).toBe(1000000);
    expect(toCapital('1 000 000 F CFA')).toBe(1000000);
    expect(toCapital('1.000.000 FCFA')).toBe(1000000);
    expect(toCapital('un million')).toBeNull();
  });

  it('refuses a capital the database would refuse (more than 15 digits), so the status matches what is stored', () => {
    expect(toCapital(999_999_999_999_999)).toBe(999_999_999_999_999);
    expect(toCapital(1_000_000_000_000_000)).toBeNull();
    expect(toCapital('1.000.000.000.000.000 F')).toBeNull();
    const parsed = parseKybReading('statuts', { answers: { capital: answer('1000000000000000') } })!;
    expect(parsed.values.capital).toBeNull();
    expect(kybReadingStatus('statuts', parsed.values, parsed.fields, '2026-12-06')).toBe('unreadable');
  });
});

describe('parseKybReading', () => {
  it('normalises the values of each type', () => {
    expect(parseKybReading('statuts', { answers: { capital: answer('1.000.000 FCFA'), gerant: answer(' KOSSI  Ibrahim ') } })!.values)
      .toEqual({ capital: 1000000, gerant: 'KOSSI Ibrahim' });
    expect(parseKybReading('statuts', { answers: { capital: answer('1.000.000,00 F'), gerant: answer('X') } })!.values.capital).toBe(1000000);
    expect(parseKybReading('ifu', { answers: { ifu_number: answer('IFU : 0001 2345-b'), regime: answer('Réel simplifié d’imposition'), division_fiscale: answer('DME Ouaga I') } })!.values)
      .toEqual({ ifu_number: '00012345B', regime: 'RSI', division_fiscale: 'DME Ouaga I' });
    expect(parseKybReading('asf', { answers: { issued_on: answer('02/11/2026') } })!.values).toEqual({ issued_on: '2026-11-02', valid_until: null });
  });

  it('drops a value the model thinks is not on the document, keeping its confidence', () => {
    const p = parseKybReading('cnss', { answers: { valid_until: answer('2027-01-01', 0.4, 0.7) } })!;
    expect(p.values.valid_until).toBeNull();
    expect(p.fields.valid_until).toEqual({ source: 'ocr', confidence: 0.4, p_null: 0.7 });
  });

  it('never keeps a bank name that carries the account number', () => {
    const rib = (bank: string) => parseKybReading('rib', { answers: { bank_name: answer(bank), account_number: answer(FULL_ACCOUNT) } })!.values;
    expect(rib(`Coris Bank ${FULL_ACCOUNT}`)).toEqual({ bank_name: 'Coris Bank', account_last4: '8901' });
    expect(rib('Coris Bank 0123 4567 8901')).toEqual({ bank_name: 'Coris Bank', account_last4: '8901' });
    expect(rib('Coris Bank International')).toEqual({ bank_name: 'Coris Bank International', account_last4: '8901' });
  });

  it('cuts every digit out of the bank name (part of the account), keeping the name', () => {
    const bank = (name: string) => parseKybReading('rib', { answers: { bank_name: answer(name), account_number: answer(FULL_ACCOUNT) } })!.values.bank_name;
    expect(bank('Coris Bank 0123')).toBe('Coris Bank');
    expect(bank('Coris Bank 01 23')).toBe('Coris Bank');
    // whatever is between the digits that is not a letter: slashes, commas, a no-break space, brackets left empty
    expect(bank('Coris Bank 01/23/45/67')).toBe('Coris Bank');
    expect(bank('Coris Bank 01, 23')).toBe('Coris Bank');
    expect(bank('Coris Bank 01\u00a023')).toBe('Coris Bank');
    expect(bank('Coris Bank (0123)')).toBe('Coris Bank');
    expect(bank('Coris Bank - 0123-4567')).toBe('Coris Bank');
    expect(bank('Coris Bank, compte n° 0123 4567')).toBe('Coris Bank');
    expect(bank('Coris Bank 0123 (Ouagadougou)')).toBe('Coris Bank (Ouagadougou)');
    expect(bank('Banque 2000')).toBe('Banque');
    expect(bank('0123 4567 8901')).toBeNull();
    expect(bank('n° 0123')).toBeNull();
    expect(bank('Banque 2')).toBe('Banque');
    expect(bank('Coris Bank 01')).toBe('Coris Bank');
    expect(bank('BOA 12 Burkina')).toBe('BOA Burkina');
  });

  it('ignores answers for keys of other types, and accepts a list of answers', () => {
    const p = parseKybReading('rib', { answers: [{ field: 'account_number', ...answer(123456789) }, { field: 'denomination', ...answer('X') }] })!;
    expect(p.values).toEqual({ bank_name: null, account_last4: '6789' });
    expect(Object.keys(p.fields)).toEqual(['account_last4']);
  });
});
