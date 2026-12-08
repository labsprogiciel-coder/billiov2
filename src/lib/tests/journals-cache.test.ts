// @vitest-environment jsdom
// useJournalsData's cache (accounting-hooks.ts): a post or delete sent as the Journaux page goes away
// (its deferred actions are sent on unmount) must reach the cache, so coming back doesn't show the
// entry as it was (a draft with a live « Comptabiliser » that would post it twice).
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntry } from '@/lib/accounting-data';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  entries: [] as JournalEntry[],
  post: vi.fn<(id: string) => Promise<void>>(),
  remove: vi.fn<(id: string) => Promise<void>>(),
  /** Holds the reads after the first one, to look at what the cache shows first. */
  hold: false,
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => ({ orgId: 'org-cache' }) }));
vi.mock('@/lib/supabase', () => ({
  supabase: { channel: () => ({ on: () => ({ subscribe: () => ({}) }) }), removeChannel: () => {} },
}));
vi.mock('@/lib/api/accounting', () => ({
  fetchAccountClasses: async () => ({}),
  fetchAccounts: async () => [],
  fetchJournals: async () => ({}),
  fetchFiscalPeriods: async () => [],
  fetchOpeningBalances: async () => ({}),
  fetchJournalEntries: () => (api.hold ? new Promise(() => {}) : Promise.resolve(api.entries.map(e => ({ ...e })))),
  fetchFixedAssets: async () => [],
  postJournalEntry: (id: string) => api.post(id),
  deleteJournalEntry: (id: string) => api.remove(id),
  createManualJournalEntry: async () => 'new',
  moveEntryDocuments: async () => 0,
  createFixedAsset: async () => {},
  createAccount: async () => {},
  closeFiscalPeriod: async () => {},
}));

import { useJournalsData } from '@/lib/accounting-hooks';

type Hook = ReturnType<typeof useJournalsData>;
let hook: Hook;
function Probe() { hook = useJournalsData(true); return null; }

const draft = (id: string): JournalEntry => ({ id, journal: 'VE', date: '2026-12-05', piece: id, label: id, posted: false, lines: [] });
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  api.entries = [draft('d1'), draft('d2')];
  api.hold = false;
  // The server: a post or delete changes what the next read returns
  api.post.mockReset().mockImplementation(async id => { api.entries = api.entries.map(e => (e.id === id ? { ...e, posted: true } : e)); });
  api.remove.mockReset().mockImplementation(async id => { api.entries = api.entries.filter(e => e.id !== id); });
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); });

const mount = async () => { await act(async () => { root.render(h(Probe)); }); };

describe('useJournalsData cache', () => {
  it('a post sent as the page goes away shows posted on the next visit', async () => {
    await mount();
    expect(hook.data?.entries.find(e => e.id === 'd1')?.posted).toBe(false);
    let send!: Promise<void>;
    act(() => { send = hook.postEntry('d1'); root.unmount(); });
    await act(async () => { await send; });
    root = createRoot(host);
    api.hold = true;
    await mount();
    expect(hook.data?.entries.find(e => e.id === 'd1')?.posted).toBe(true);
  });

  it('a delete sent as the page goes away reaches the cache too', async () => {
    await mount();
    let send!: Promise<void>;
    act(() => { send = hook.removeEntry('d2'); root.unmount(); });
    await act(async () => { await send; });
    root = createRoot(host);
    api.hold = true;
    await mount();
    expect(hook.data?.entries.map(e => e.id)).toEqual(['d1']);
  });

  it('a post that fails once the page is gone drops the cache, so the next visit reads the entries again', async () => {
    await mount();
    api.post.mockRejectedValue(new Error('denied'));
    let send!: Promise<void>;
    act(() => { send = hook.postEntry('d1'); root.unmount(); });
    await act(async () => { await send.catch(() => {}); });
    root = createRoot(host);
    api.hold = true;
    await mount();
    expect(hook.data).toBeNull();
    expect(hook.loading).toBe(true);
  });
});
