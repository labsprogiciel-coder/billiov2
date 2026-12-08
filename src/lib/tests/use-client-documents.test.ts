// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The KYB documents hook (src/lib/use-client-documents.ts): polling while a reading runs, and the answers of a
// reading or a correction that must never bring back a replaced file nor show a failure the database does not have.

const m = vi.hoisted(() => ({
  fetchClientDocuments: vi.fn(),
  requestKybReading: vi.fn(),
  correctKybValue: vi.fn(),
  keepKybRecord: vi.fn(),
  uploadClientDocument: vi.fn(),
  removeClientDocument: vi.fn(),
  setClientDocumentStatus: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => ({ orgId: 'org', showToast: m.showToast }) }));
vi.mock('@/lib/api/client-documents', () => ({
  KYB_FILE_CHANGED_MESSAGE: 'file changed',
  KYB_READING_IN_PROGRESS_MESSAGE: 'reading in progress',
  KYB_VALUE_CHANGED_MESSAGE: 'value changed',
  fetchClientDocuments: m.fetchClientDocuments,
  keepKybRecord: m.keepKybRecord,
  requestKybReading: m.requestKybReading,
  correctKybValue: m.correctKybValue,
  clientDocumentUrl: vi.fn(), removeClientDocument: m.removeClientDocument, setClientDocumentDates: vi.fn(),
  setClientDocumentStatus: m.setClientDocumentStatus, uploadClientDocument: m.uploadClientDocument,
}));

import type { ClientDocument } from '@/lib/kyb';
import { useClientDocuments, type ClientDocumentsApi } from '@/lib/use-client-documents';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const doc = (over: Partial<ClientDocument> = {}): ClientDocument => ({
  id: 'd1', clientCode: 'KB', docType: 'rccm', filePath: 'org/KB/rccm-a.pdf', fileName: 'a.pdf', status: 'pending',
  readStatus: 'failed', readValues: {}, readFields: {}, ...over,
});

let host: HTMLDivElement;
let root: Root;
let api: ClientDocumentsApi;
function Probe() { api = useClientDocuments(); return null; }

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const f of [m.fetchClientDocuments, m.requestKybReading, m.correctKybValue, m.keepKybRecord, m.uploadClientDocument, m.removeClientDocument, m.setClientDocumentStatus, m.showToast]) f.mockReset();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mount(docs: ClientDocument[]) {
  m.fetchClientDocuments.mockResolvedValueOnce(docs);
  act(() => root.render(h(Probe)));
  await flush();
}

describe('useClientDocuments', () => {
  it('polls again after a failed fetch while a reading is under way', async () => {
    await mount([doc({ readStatus: 'reading', uploadedAt: new Date().toISOString() })]);
    m.fetchClientDocuments.mockRejectedValueOnce(new Error('network'));
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    const read = doc({ readStatus: 'read', readValues: { denomination: 'KOSSI BTP' } });
    m.fetchClientDocuments.mockResolvedValueOnce([read]);
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(m.fetchClientDocuments).toHaveBeenCalledTimes(3);
    expect(api.docs[0]!.readStatus).toBe('read');
  });

  it('does not mark a refused reading failed: it shows the row as the database has it', async () => {
    const before = doc();
    await mount([before]);
    // another tab started it first: the Worker answers 409
    m.requestKybReading.mockRejectedValueOnce(new Error('Ce document est déjà lu, ou sa lecture est en cours.'));
    const reading = doc({ readStatus: 'reading', readAt: new Date().toISOString() });
    m.fetchClientDocuments.mockResolvedValueOnce([reading]);
    await act(async () => { await api.reread(before); });
    await flush();
    expect(api.docs[0]!.readStatus).toBe('reading');
    expect(m.showToast).toHaveBeenCalledWith('Ce document est déjà lu, ou sa lecture est en cours.', true);
  });

  it('never lets the answer of a reading bring back a file replaced meanwhile', async () => {
    for (const outcome of ['answered', 'refused'] as const) {
      const a = doc();
      await mount([a]);
      let settle!: { ok: (v: unknown) => void; ko: (e: unknown) => void };
      m.requestKybReading.mockReturnValueOnce(new Promise((ok, ko) => { settle = { ok, ko }; }));
      m.fetchClientDocuments.mockReturnValue(new Promise(() => {}));
      let done!: Promise<boolean>;
      act(() => { done = api.reread(a); });
      // the same row gets a new file while the old one is being read
      const b = doc({ filePath: 'org/KB/rccm-b.pdf', readStatus: 'pending' });
      m.uploadClientDocument.mockResolvedValueOnce(b);
      m.requestKybReading.mockReturnValue(new Promise(() => {}));
      await act(async () => { await api.upload({ clientCode: 'KB', docType: 'rccm', file: new File(['x'], 'b.pdf') }); });
      await act(async () => {
        if (outcome === 'answered') settle.ok({ status: 'read', values: { denomination: 'OLD' }, fields: {} });
        else settle.ko(new Error('Le fichier a été remplacé pendant la lecture.'));
        await done;
      });
      expect(api.docs).toHaveLength(1);
      expect(api.docs[0]).toMatchObject({ filePath: 'org/KB/rccm-b.pdf', readStatus: 'pending', readValues: {} });
      act(() => root.unmount());
      root = createRoot(host);
      m.fetchClientDocuments.mockReset();
    }
  });

  // A correction and « Garder la fiche » show at once, and are sent once their « Annuler » line has run out (8 s)
  const runOut = () => act(async () => { await vi.advanceTimersByTimeAsync(8000); });

  it('fetches the list again when a correction finds the file replaced', async () => {
    const a = doc({ readStatus: 'to_check', readValues: { denomination: 'X' } });
    await mount([a]);
    m.correctKybValue.mockRejectedValueOnce(new Error('file changed'));
    const b = doc({ filePath: 'org/KB/rccm-b.pdf', readStatus: 'pending' });
    m.fetchClientDocuments.mockResolvedValueOnce([b]);
    await act(async () => { await api.correct(a, 'denomination', 'X'); });
    expect(m.correctKybValue).not.toHaveBeenCalled();
    await runOut();
    await flush();
    expect(m.correctKybValue).toHaveBeenCalledWith('d1', 'denomination', 'X', 'org/KB/rccm-a.pdf');
    expect(api.docs[0]!.filePath).toBe('org/KB/rccm-b.pdf');
  });

  it('fetches the list again when a correction finds a reading under way', async () => {
    const a = doc({ readStatus: 'to_check', readValues: { denomination: 'X' } });
    await mount([a]);
    m.correctKybValue.mockRejectedValueOnce(new Error('reading in progress'));
    const reading = doc({ readStatus: 'reading', readAt: new Date().toISOString(), readValues: { denomination: 'X' } });
    m.fetchClientDocuments.mockResolvedValueOnce([reading]);
    await act(async () => { await api.correct(a, 'denomination', 'Y'); });
    // Shown at once, as the database will have it
    expect(api.docs[0]!.readValues.denomination).toBe('Y');
    expect(api.docs[0]!.readFields.denomination).toMatchObject({ source: 'user' });
    await runOut();
    await flush();
    expect(m.showToast).toHaveBeenCalledWith('reading in progress', true);
    expect(m.fetchClientDocuments).toHaveBeenCalledTimes(2);
    expect(api.docs[0]!.readStatus).toBe('reading');
  });

  it('never lets the answer of « Garder la fiche » bring back a file replaced meanwhile', async () => {
    const a = doc({ readStatus: 'read', readValues: { rccm_number: 'BF-OUA-2019-B-1234' } });
    await mount([a]);
    let settle!: (v: unknown) => void;
    m.keepKybRecord.mockReturnValueOnce(new Promise(ok => { settle = ok; }));
    await act(async () => { await api.keep(a, 'rccm_number', 'BF-OUA-2015-B-1201'); });
    await runOut();
    expect(m.keepKybRecord).toHaveBeenCalledWith('d1', 'rccm_number', 'BF-OUA-2015-B-1201', 'BF-OUA-2019-B-1234', 'org/KB/rccm-a.pdf');
    // the same row gets a new file before the answer comes back
    const b = doc({ filePath: 'org/KB/rccm-b.pdf', readStatus: 'pending' });
    m.uploadClientDocument.mockResolvedValueOnce(b);
    m.fetchClientDocuments.mockReturnValue(new Promise(() => {}));
    await act(async () => { await api.upload({ clientCode: 'KB', docType: 'rccm', file: new File(['x'], 'b.pdf') }); });
    await act(async () => {
      settle({ ...a, readFields: { rccm_number: { source: 'ocr', confidence: 0.95, kept: { value: 'BF-OUA-2015-B-1201' } } } });
    });
    await flush();
    expect(api.docs).toHaveLength(1);
    expect(api.docs[0]).toMatchObject({ filePath: 'org/KB/rccm-b.pdf', readStatus: 'pending', readFields: {} });
  });

  it('fetches the list again when « Garder la fiche » finds the value read corrected', async () => {
    const a = doc({ readStatus: 'read', readValues: { ifu_number: '00012345B' } });
    await mount([a]);
    m.keepKybRecord.mockRejectedValueOnce(new Error('value changed'));
    const corrected = doc({ readStatus: 'read', readValues: { ifu_number: '00012345C' } });
    m.fetchClientDocuments.mockResolvedValueOnce([corrected]);
    await act(async () => { await api.keep(a, 'ifu_number', '00099999Z'); });
    await runOut();
    await flush();
    expect(m.showToast).toHaveBeenCalledWith('value changed', true);
    expect(api.docs[0]!.readValues.ifu_number).toBe('00012345C');
  });

  it('takes back « Garder la fiche » and a correction before they are sent', async () => {
    const meta = { source: 'ocr' as const, confidence: 0.3, p_null: 0.01 };
    const a = doc({ readStatus: 'to_check', readValues: { rccm_number: 'R', denomination: 'X' }, readFields: { rccm_number: meta, denomination: meta } });
    await mount([a]);
    await act(async () => { await api.keep(a, 'rccm_number', 'FICHE', 'fact:rccm'); });
    expect(api.docs[0]!.readFields.rccm_number!.kept).toMatchObject({ value: 'FICHE' });
    const line = api.lines!.find(l => l.where === 'fact:rccm')!;
    expect(line).toMatchObject({ clientCode: 'KB', text: 'Fiche gardée', sub: 'N° RCCM · Extrait RCCM' });
    await act(async () => { await line.onUndo!(); });
    expect(api.docs[0]).toEqual(a);
    expect(api.lines).toEqual([]);
    await act(async () => { await api.correct(a, 'denomination', 'Y'); });
    expect(api.lines![0]).toMatchObject({ where: 'kyb', text: 'Information corrigée' });
    await act(async () => { await api.lines![0]!.onUndo!(); });
    await runOut();
    expect(m.keepKybRecord).not.toHaveBeenCalled();
    expect(m.correctKybValue).not.toHaveBeenCalled();
    expect(api.docs[0]).toEqual(a);
    expect(m.showToast).not.toHaveBeenCalled();
  });

  it('deletes a piece once its line has run out, and brings it back on « Annuler »', async () => {
    const a = doc({ readStatus: 'read' });
    await mount([a]);
    await act(async () => { await api.remove(a); });
    expect(api.docs).toEqual([]);
    expect(api.lines![0]).toMatchObject({ clientCode: 'KB', where: 'kyb', text: 'Pièce supprimée', sub: 'Extrait RCCM' });
    await act(async () => { await api.lines![0]!.onUndo!(); });
    expect(api.docs).toEqual([a]);
    await runOut();
    expect(m.removeClientDocument).not.toHaveBeenCalled();

    await act(async () => { await api.remove(a); });
    await runOut();
    expect(m.removeClientDocument).toHaveBeenCalledWith('org', a);
    expect(api.docs).toEqual([]);
    expect(api.lines).toEqual([]);
    expect(m.showToast).not.toHaveBeenCalled();
  });

  it('marks a piece checked at once, with « Annuler » that sets its state back', async () => {
    const a = doc({ readStatus: 'read', status: 'pending' });
    await mount([a]);
    m.setClientDocumentStatus.mockResolvedValueOnce({ ...a, status: 'verified' }).mockResolvedValueOnce(a);
    await act(async () => { await api.setStatus(a, 'verified'); });
    expect(api.docs[0]!.status).toBe('verified');
    expect(api.lines![0]).toMatchObject({ where: 'kyb', text: 'Pièce vérifiée', sub: 'Extrait RCCM' });
    await act(async () => { await api.lines![0]!.onUndo!(); });
    expect(m.setClientDocumentStatus).toHaveBeenLastCalledWith('org', 'd1', 'pending');
    expect(api.docs[0]!.status).toBe('pending');
    expect(api.lines).toEqual([]);
    expect(m.showToast).not.toHaveBeenCalled();
  });
});
