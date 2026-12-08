// @vitest-environment jsdom
// « Dupliquer » on the Devis list (lot 3): no page change and no floating toast. The copy
// lands in « Brouillons » with a green line « DEV-0124 créé à partir de DEV-0113 » whose
// « Annuler » deletes it.
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Quote } from '@/lib/schemas';

const state = vi.hoisted(() => ({
  quotes: [] as Quote[],
  setQuotes: (() => {}) as (u: unknown) => void,
  showToast: vi.fn(),
  save: vi.fn(),
  remove: vi.fn<(...a: unknown[]) => Promise<void>>(async () => {}),
  path: '',
}));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/api/quotes', async () => {
  const real = await vi.importActual<typeof import('@/lib/api/quotes')>('@/lib/api/quotes');
  return { ...real, removeQuote: state.remove };
});
vi.mock('@/lib/api/quote-drafts', () => ({ saveQuoteDraft: state.save }));
vi.mock('@/lib/api/line-items', () => ({ fetchLineItems: async () => [] }));
vi.mock('@/lib/use-quote-pdf', () => ({ useQuotePdf: () => ({ download: vi.fn(), downloading: null, ready: true }) }));
vi.mock('@/lib/use-team', () => ({ useTeam: () => [] }));
vi.mock('@/lib/use-reassign', () => ({ useReassign: () => ({ reassign: async () => true, busy: false }) }));
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => ({ writable: true, deletable: true, managesOrg: false }) }));
vi.mock('@/lib/command-intent', () => ({ useCommandIntent: () => {} }));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    quotes: state.quotes, setQuotes: state.setQuotes, invoices: [], showToast: state.showToast,
    clientsMap: { SOF: { name: 'SOFITEX', city: '', av: 'av-a' } },
    userId: 'u-1', userRole: 'admin', orgId: 'org-1', orgSettings: { name: 'Billio' }, loading: false, setActivity: vi.fn(),
  }),
}));

const done: Quote = { id: 'DEV-0113', subject: 'Audit', client: 'SOF', issued: '2026-10-01', valid: '2026-10-15', expSoon: false, amount: 500_000, status: 'declined' };
const copyOf: Quote = { ...done, id: 'DEV-0124', issued: '2026-12-07', valid: '2026-12-21', status: 'draft' };

describe('QuotesPage « Dupliquer »', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 7, 10));
    state.showToast.mockReset();
    state.remove.mockReset(); state.remove.mockResolvedValue(undefined);
    state.save.mockReset(); state.save.mockResolvedValue(copyOf);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

  async function render() {
    const { default: QuotesPage } = await import('@/pages/QuotesPage');
    function Where() { state.path = useLocation().pathname; return null; }
    function Harness() {
      const [quotes, setQuotes] = useState<Quote[]>([done]);
      state.quotes = quotes;
      state.setQuotes = setQuotes as (u: unknown) => void;
      return h(Routes, null, h(Route, { path: '*', element: h('div', null, h(Where), h(QuotesPage)) }));
    }
    await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/quotes'] }, h(Harness))); });
  }
  const rowOf = (ref: string) => [...host.querySelectorAll('tbody tr')].find(tr => tr.textContent?.includes(ref));
  const groupOf = (ref: string) => rowOf(ref)?.closest('tbody')?.querySelector('.dt-group-label')?.textContent;
  const duplicate = async () => {
    // « Terminés » is folded: unfold it, then « Dupliquer » sits in the row's « ⋯ »
    const fold = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Terminés') && b.closest('tbody, thead, .dt-group'));
    if (fold && !rowOf('DEV-0113')) await act(async () => { fold.click(); });
    const dup = host.querySelector<HTMLButtonElement>('[aria-label="Actions pour DEV-0113"] [aria-label^="Dupliquer"]')
      ?? await (async () => {
        const more = host.querySelector<HTMLButtonElement>('[aria-label="Actions pour DEV-0113"] .dt-menu-root > button');
        await act(async () => { more!.click(); });
        return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent?.includes('Dupliquer'))!;
      })();
    await act(async () => { dup.click(); });
  };

  it('stays on the list and shows the copy in « Brouillons » with its green line, no toast', async () => {
    await render();
    await duplicate();
    expect(state.save).toHaveBeenCalled();
    expect(state.path).toBe('/quotes');
    expect(state.showToast).not.toHaveBeenCalled();
    expect(groupOf('DEV-0124')).toContain('Brouillons');
    const line = rowOf('DEV-0124')?.querySelector('.confirm-line');
    expect(line?.textContent).toContain('DEV-0124 créé à partir de DEV-0113');
    expect(line?.textContent).toContain('Annuler');
  });

  it('« Annuler » deletes the copy', async () => {
    await render();
    await duplicate();
    const undo = [...(rowOf('DEV-0124')?.querySelectorAll('button') ?? [])].find(b => b.textContent === 'Annuler')!;
    await act(async () => { undo.click(); });
    expect(state.remove).toHaveBeenCalledWith('org-1', 'DEV-0124');
    expect(rowOf('DEV-0124')).toBeUndefined();
  });
});
