import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CLAIRIC_FIELDS, clairicRequest, handleDocuments, parseClairic, type AiRunner, type DocumentsEnv } from '../../../worker/documents';
import { crossChecks, needsCheck, normaliseIfu, normaliseKind, readingStatus } from '../../../worker/vault-rules';

// PRO-193: POST /api/documents/:id/read, the Coffre's automatic reading.

const ID = '0b6f6d1e-2c3a-4f5b-8d9e-0a1b2c3d4e5f';
const ROW = {
  id: ID, org_id: 'org-1', file_path: `org-1/${ID}-recu.jpg`, mime_type: 'image/jpeg', size_bytes: 1234,
  read_status: 'pending', read_at: null, fields: {},
  kind: 'autre', doc_date: null, doc_number: null, supplier_name: null, supplier_ifu: null, amount_ht: null, amount_tva: null, amount_ttc: null,
};
const answer = (value: unknown, confidence = 0.95, p_null = 0.01) => ({ value, confidence, p_null });
const GOOD = {
  answers: {
    kind: answer('facture_fournisseur'),
    doc_date: answer('2026-11-03'),
    doc_number: answer('FA-0042'),
    supplier_name: answer('SONABEL'),
    supplier_ifu: answer('0001 2345 A'),
    amount_ht: answer(100000),
    amount_tva: answer(18000),
    amount_ttc: answer('118 000'),
  },
};

let calls: { url: string; method: string; body: unknown; headers: Record<string, string> }[];
let row: unknown;
let mayRead: boolean;
let startError: string | null;
let aiOutput: () => unknown;
let run: Mock<AiRunner['run']>;
let env: DocumentsEnv;

beforeEach(() => {
  calls = []; row = ROW; aiOutput = () => GOOD; mayRead = true; startError = null;
  run = vi.fn<AiRunner['run']>(async () => aiOutput());
  env = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', AI: { run } };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null, headers });
    const u = new URL(String(input));
    if (u.host !== 'db.test') throw new Error(`unexpected ${input}`);
    if (u.pathname === '/rest/v1/documents') return row ? new Response(JSON.stringify(row)) : new Response('{"code":"PGRST116"}', { status: 406 });
    if (u.pathname.startsWith('/storage/v1/object/authenticated/documents/')) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
    if (u.pathname === '/rest/v1/rpc/can_request_document_reading') return new Response(JSON.stringify(mayRead));
    if (u.pathname === '/rest/v1/rpc/apply_document_reading') {
      const status = (JSON.parse(String(init!.body)) as { p_status: string }).p_status;
      if (status === 'reading' && startError) return new Response(startError, { status: 400 });
      return new Response('null');
    }
    throw new Error(`unexpected ${input}`);
  }));
});
afterEach(() => vi.unstubAllGlobals());

const USER = { Authorization: 'Bearer user-token', 'X-Supabase-Apikey': 'anon-key' };
const call = (init: RequestInit = { method: 'POST', headers: USER }, path = `/api/documents/${ID}/read`) => {
  const req = new Request(`https://billio.test${path}`, init);
  return handleDocuments(req, env, new URL(req.url));
};
const rpcs = () => calls.filter((c) => c.url.endsWith('/rpc/apply_document_reading'));

describe('/api/documents/:id/read', () => {
  it('ignores other paths, and refuses other methods', async () => {
    expect(await call(undefined, '/api/documents/abc/read')).toBeNull();
    expect(await call(undefined, '/api/pay/x')).toBeNull();
    expect((await call({ method: 'GET', headers: USER }))!.status).toBe(405);
  });

  it('answers 503 without the AI binding or the service key', async () => {
    env = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service' };
    expect((await call())!.status).toBe(503);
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
    const r = await call();
    expect(r!.status).toBe(404);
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
    row = { ...ROW, read_status: 'unreadable' };
    expect((await call())!.status).toBe(200);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('answers 409 when another request started the reading first', async () => {
    startError = '{"code":"55000","message":"document_not_rereadable"}';
    const r = await call();
    expect(r!.status).toBe(409);
    expect(run).not.toHaveBeenCalled();
    expect(rpcs()).toHaveLength(1);
  });

  it('refuses a file too large or of another type without calling the model', async () => {
    row = { ...ROW, size_bytes: 11 * 1024 * 1024 };
    expect((await call())!.status).toBe(422);
    row = { ...ROW, size_bytes: 5 * 1024 * 1024 };
    const r = await call();
    expect(r!.status).toBe(422);
    expect((await r!.json() as { message: string }).message).toBe('Fichier trop lourd pour la lecture automatique (4 Mo max).');
    row = { ...ROW, mime_type: 'text/html' };
    expect((await call())!.status).toBe(422);
    expect(run).not.toHaveBeenCalled();
    expect(rpcs()).toHaveLength(0);
    expect(calls.some((c) => c.url.includes('/storage/'))).toBe(false);
  });

  it('reads the row and the file as the user, and writes the result with the service role only', async () => {
    const r = await call();
    expect(r!.status).toBe(200);
    const body = await r!.json() as { status: string; values: Record<string, unknown>; fields: Record<string, { source: string; confidence: number }> };
    expect(body.status).toBe('read');
    expect(body.values).toEqual({
      kind: 'facture_fournisseur', doc_date: '2026-11-03', doc_number: 'FA-0042', supplier_name: 'SONABEL',
      supplier_ifu: '00012345A', amount_ht: 100000, amount_tva: 18000, amount_ttc: 118000,
    });
    expect(body.fields.amount_ttc).toEqual({ source: 'ocr', confidence: 0.95, p_null: 0.01 });

    const rest = calls.find((c) => c.url.includes('/rest/v1/documents?'))!;
    expect(rest.url).toBe(`https://db.test/rest/v1/documents?id=eq.${ID}&select=id,org_id,file_path,mime_type,size_bytes,read_status,read_at,fields,kind,doc_date,doc_number,supplier_name,supplier_ifu,amount_ht,amount_tva,amount_ttc`);
    const can = calls.find((c) => c.url.endsWith('/rpc/can_request_document_reading'))!;
    expect(can.headers).toMatchObject({ authorization: 'Bearer user-token', apikey: 'anon-key' });
    expect(can.body).toEqual({ p_id: ID });
    expect(rest.headers).toMatchObject({ authorization: 'Bearer user-token', apikey: 'anon-key', accept: 'application/vnd.pgrst.object+json' });
    const storage = calls.find((c) => c.url.includes('/storage/'))!;
    expect(storage.url).toBe(`https://db.test/storage/v1/object/authenticated/documents/org-1/${ID}-recu.jpg`);
    expect(storage.headers).toMatchObject({ authorization: 'Bearer user-token', apikey: 'anon-key' });

    // the service key goes to apply_document_reading and nowhere else
    for (const c of calls) {
      const isRpc = c.url === 'https://db.test/rest/v1/rpc/apply_document_reading';
      expect(c.headers.authorization === 'Bearer service').toBe(isRpc);
      expect(c.headers.apikey === 'service').toBe(isRpc);
    }
    expect(rpcs().map((c) => (c.body as { p_status: string }).p_status)).toEqual(['reading', 'read']);
    expect(rpcs()[0]!.body).toEqual({ p_id: ID, p_values: {}, p_fields: {}, p_status: 'reading', p_error: null });
    expect(rpcs()[1]!.body).toMatchObject({ p_id: ID, p_values: body.values, p_fields: body.fields, p_status: 'read', p_error: null });

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toBe('@cf/cloudflare/clairic');
    expect((run.mock.calls[0]![1] as { images: string[] }).images).toEqual([`data:image/jpeg;base64,${btoa(String.fromCharCode(0xff, 0xd8, 0xff, 1, 2, 3))}`]);
    expect(JSON.stringify(body)).not.toContain('service');
  });

  it('marks the reading failed and answers 502 when the model throws', async () => {
    run.mockRejectedValueOnce(new Error('model overloaded'));
    const r = await call();
    expect(r!.status).toBe(502);
    expect(rpcs().map((c) => c.body)).toEqual([
      { p_id: ID, p_values: {}, p_fields: {}, p_status: 'reading', p_error: null },
      { p_id: ID, p_values: {}, p_fields: {}, p_status: 'failed', p_error: 'model overloaded' },
    ]);
  });

  it('marks the reading failed when the model answers something else', async () => {
    aiOutput = () => 'not an answer';
    expect((await call())!.status).toBe(502);
    expect((rpcs()[1]!.body as { p_status: string }).p_status).toBe('failed');
  });

  it('asks for a check when a value is read with low confidence', async () => {
    aiOutput = () => ({ answers: { ...GOOD.answers, amount_ttc: answer(118000, 0.55) } });
    const r = await call();
    expect((await r!.json() as { status: string }).status).toBe('to_check');
    expect((rpcs()[1]!.body as { p_status: string }).p_status).toBe('to_check');
  });

  it('says « unreadable » when neither an amount nor a date was read', async () => {
    aiOutput = () => ({ answers: { kind: answer('recu'), doc_date: answer(null, 0.2, 0.9), amount_ttc: answer('illisible', 0.1, 0.4) } });
    const r = await call();
    expect((await r!.json() as { status: string }).status).toBe('unreadable');
  });

  it('sends every read value: protecting a user correction is the database function’s job', async () => {
    // a field the user corrected is still sent (as read); apply_document_reading keeps the user's value
    row = { ...ROW, fields: { amount_ttc: { source: 'user', confidence: null, p_null: null } } };
    await call();
    expect((rpcs()[1]!.body as { p_values: Record<string, unknown> }).p_values.amount_ttc).toBe(118000);
  });

  it('computes the status with the values the user corrected, which the reading keeps', async () => {
    const user = { source: 'user', confidence: null, p_null: null, by_name: 'Awa' };
    // the user typed the total and the date; the model reads nothing
    row = { ...ROW, read_status: 'failed', amount_ttc: 50000, doc_date: '2026-11-02', fields: { amount_ttc: user, doc_date: user } };
    aiOutput = () => ({ answers: { kind: answer('recu') } });
    let r = await call();
    let body = await r!.json() as { status: string; values: Record<string, unknown>; fields: Record<string, unknown> };
    expect(body.status).toBe('read');
    expect(body.values).toMatchObject({ amount_ttc: 50000, doc_date: '2026-11-02' });
    expect(body.fields.amount_ttc).toEqual(user);
    expect((rpcs()[1]!.body as { p_status: string }).p_status).toBe('read');

    // the model's total disagrees with HT + TVA, but the total is the user's: nothing of the model's to check
    row = { ...ROW, read_status: 'unreadable', amount_ttc: '118000', fields: { amount_ttc: user } };
    aiOutput = () => ({ answers: { ...GOOD.answers, amount_ttc: answer(99999, 0.3) } });
    r = await call();
    body = await r!.json() as typeof body;
    expect(body.status).toBe('read');
    expect(body.values.amount_ttc).toBe(118000);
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

describe('clairicRequest', () => {
  it('embeds an image as a data URL, with the fields and the reference date', () => {
    const req = clairicRequest(new Uint8Array([104, 105]), 'image/png', '2026-12-05');
    expect(req).toMatchObject({ model: 'clairic', reference_date: '2026-12-05', images: ['data:image/png;base64,aGk='] });
    expect(req.documents).toBeUndefined();
    // text answers are spans of the state: no context sentence there
    expect(req.state).toBe('');
    const fields = req.fields as Record<string, Record<string, unknown>>;
    expect(Object.keys(fields)).toEqual(['kind', 'doc_date', 'doc_number', 'supplier_name', 'supplier_ifu', 'amount_ht', 'amount_tva', 'amount_ttc']);
    expect(fields.kind).toMatchObject({ type: 'enum', enum: ['recu', 'facture_fournisseur', 'releve', 'contrat', 'attestation', 'autre'] });
    expect(fields.doc_date).toMatchObject({ type: 'date', source_only: true });
    expect(fields.amount_ttc).toMatchObject({ type: 'number', integer: true, minimum: 0, unit: 'XOF', source_only: true });
    expect(String(fields.amount_ttc!.instructions)).toContain('F CFA');
  });

  it('only uses keys valid for each field type', () => {
    for (const [name, spec] of Object.entries(CLAIRIC_FIELDS)) {
      const allowed = ALLOWED[spec.type as string];
      expect(allowed, `${name}: type ${String(spec.type)}`).toBeDefined();
      for (const key of Object.keys(spec)) expect(allowed, `${name}.${key}`).toContain(key);
      // source_only excludes knowledge and null_threshold
      if (spec.source_only) expect(spec.knowledge ?? spec.null_threshold).toBeUndefined();
    }
  });

  it('accepts IFU as printed, refuses anything else', () => {
    const ifu = new RegExp(CLAIRIC_FIELDS.supplier_ifu.pattern as string);
    for (const ok of ['00123456X', 'IFU : 0012 3456 X', '00123456-x', 'IFU N° 00123456A']) expect(ifu.test(ok), ok).toBe(true);
    for (const bad of ['1234567X', '00123456', 'SONABEL']) expect(ifu.test(bad), bad).toBe(false);
  });

  it('embeds a PDF as a document data URL', () => {
    const req = clairicRequest(new Uint8Array([37, 80, 68, 70]), 'application/pdf', '2026-12-05');
    expect(req.documents).toEqual(['data:application/pdf;base64,JVBERg==']);
    expect(req.images).toBeUndefined();
  });

  it('encodes files larger than one chunk', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    const [url] = clairicRequest(bytes, 'image/jpeg', '2026-12-05').images as string[];
    expect(url!.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(Uint8Array.from(atob(url!.slice('data:image/jpeg;base64,'.length)), (c) => c.charCodeAt(0))).toEqual(bytes);
  });
});

describe('parseClairic', () => {
  it('normalises amounts, dates, IFU and the kind', () => {
    const p = parseClairic({ answers: {
      kind: answer('Reçu de caisse'), doc_date: answer('03/11/2026'), supplier_ifu: answer('ifu : 00012345-a'),
      amount_ht: answer('100.000'), amount_tva: answer('18 000 F'), amount_ttc: answer(118000.4),
    } })!;
    expect(p.values).toMatchObject({ kind: 'recu', doc_date: '2026-11-03', supplier_ifu: '00012345A', amount_ht: 100000, amount_tva: 18000, amount_ttc: 118000, doc_number: null });
    expect(p.fields.doc_number).toBeUndefined();
  });

  it('drops a value the model thinks is not on the document, keeping its confidence', () => {
    const p = parseClairic({ answers: { doc_number: answer('123', 0.4, 0.7) } })!;
    expect(p.values.doc_number).toBeNull();
    expect(p.fields.doc_number).toEqual({ source: 'ocr', confidence: 0.4, p_null: 0.7 });
  });

  it('accepts a list of answers or a nested result, and rejects anything else', () => {
    expect(parseClairic({ answers: [{ field: 'amount_ttc', ...answer(5000) }] })!.values.amount_ttc).toBe(5000);
    expect(parseClairic({ result: { answers: { doc_date: answer('2026-02-30') } } })!.values.doc_date).toBeNull();
    expect(parseClairic(null)).toBeNull();
    expect(parseClairic({ answers: 'x' })).toBeNull();
  });
});

describe('vault rules', () => {
  it('normalises the IFU and the kind', () => {
    expect(normaliseIfu(' 0001 2345-a ')).toBe('00012345A');
    expect(normaliseKind('Relevé bancaire')).toBe('releve');
    expect(normaliseKind('facture_fournisseur')).toBe('facture_fournisseur');
    expect(normaliseKind('bon de livraison')).toBe('autre');
  });

  it('cross-checks the amounts, the date and the IFU', () => {
    const today = '2026-12-05';
    expect(crossChecks({ amount_ht: 100000, amount_tva: 18000, amount_ttc: 118001, doc_date: '2026-12-05', supplier_ifu: '00012345A' }, today)).toEqual([]);
    expect(crossChecks({ amount_ht: 100000, amount_tva: 18000, amount_ttc: 120000 }, today)).toEqual(['amount_ht', 'amount_tva', 'amount_ttc']);
    expect(crossChecks({ amount_ht: 100000, amount_tva: 10000 }, today)).toEqual(['amount_tva']);
    expect(crossChecks({ doc_date: '2026-12-06' }, today)).toEqual(['doc_date']);
    expect(crossChecks({ doc_date: '1999-12-31' }, today)).toEqual(['doc_date']);
    expect(crossChecks({ supplier_ifu: '1234' }, today)).toEqual(['supplier_ifu']);
  });

  it('flags low confidence and failed checks, never a user correction', () => {
    const today = '2026-12-05';
    const values = { amount_ht: 100000, amount_tva: 18000, amount_ttc: 120000, doc_date: '2026-11-03' };
    expect(needsCheck(values, {
      amount_ht: { source: 'ocr', confidence: 0.9 }, amount_tva: { source: 'ocr', confidence: 0.9 },
      amount_ttc: { source: 'user' }, doc_date: { source: 'ocr', confidence: 0.79 },
    }, today)).toEqual(['doc_date', 'amount_ht', 'amount_tva']);
    expect(readingStatus({ doc_date: '2026-11-03' }, { doc_date: { source: 'ocr', confidence: 0.99 } }, today)).toBe('read');
    expect(readingStatus({ doc_number: 'A1' }, { doc_number: { source: 'ocr', confidence: 0.99 } }, today)).toBe('unreadable');
  });
});
