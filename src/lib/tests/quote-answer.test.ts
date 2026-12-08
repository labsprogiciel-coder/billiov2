// @vitest-environment jsdom
// The client's answer outside the list (lot 3): setQuoteStatus only writes while the quote
// still has the expected status, and the quote page's Statut card offers « Accepté / Refusé »
// with its grey line and the green line « Annuler ».
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Quote } from '@/lib/schemas';

const sb = vi.hoisted(() => {
  const calls: Array<[string, unknown[]]> = [];
  const result = { data: [{ id: 'DEV-0121' }] as unknown[] | null, error: null as unknown };
  const from = vi.fn((table: string) => {
    calls.push(['from', [table]]);
    const chain: Record<string, unknown> = {};
    for (const m of ['update', 'eq', 'in']) chain[m] = (...args: unknown[]) => { calls.push([m, args]); return chain; };
    chain.select = async () => result;
    return chain;
  });
  return { from, calls, result };
});
vi.mock('@/lib/supabase', () => ({ supabase: { from: sb.from } }));

describe('setQuoteStatus', () => {
  beforeEach(() => { sb.calls.length = 0; sb.result.data = [{ id: 'DEV-0121' }]; sb.result.error = null; });

  it('writes the status only while the quote has one of the expected ones', async () => {
    const { setQuoteStatus } = await import('@/lib/api/quotes');
    await setQuoteStatus('org-1', 'DEV-0121', 'accepted', ['sent']);
    expect(sb.calls).toEqual([
      ['from', ['quotes']], ['update', [{ status: 'accepted' }]], ['eq', ['org_id', 'org-1']], ['eq', ['id', 'DEV-0121']], ['in', ['status', ['sent']]],
    ]);
  });

  it('says so when nothing was written (changed meanwhile, or not this member’s quote)', async () => {
    const { setQuoteStatus, QuoteStatusChangedError } = await import('@/lib/api/quotes');
    sb.result.data = [];
    await expect(setQuoteStatus('org-1', 'DEV-0121', 'sent', ['accepted'])).rejects.toBeInstanceOf(QuoteStatusChangedError);
  });
});

// ── The quote page's Statut card ─────────────────────────────────────────────
const app = vi.hoisted(() => ({ quotes: [] as Quote[], setQuotes: (() => {}) as (u: unknown) => void, role: 'admin' }));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    quotes: app.quotes, setQuotes: app.setQuotes, invoices: [], showToast: vi.fn(),
    clientsMap: { ORA: { name: 'Orange Burkina', city: 'Ouagadougou', av: 'av-a' } },
    orgSettings: { name: 'Billio', taxRegime: 'RNI' }, orgId: 'org-1', loading: false, userRole: app.role,
    branding: { logoPath: '', stampPath: '' },
  }),
}));
vi.mock('@/lib/use-branding', () => ({ useOrgBranding: () => ({ logo: '', stamp: '' }) }));
vi.mock('@/lib/api/line-items', () => ({ fetchLineItems: async () => [] }));
vi.mock('@/lib/use-quote-pdf', () => ({ useQuotePdf: () => ({ download: vi.fn(), downloading: null, ready: true }) }));
vi.mock('@/lib/template-fonts', () => ({}));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));

describe('QuotePage Statut card', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 7, 10));
    sb.calls.length = 0; sb.result.data = [{ id: 'DEV-0121' }];
    app.role = 'admin';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

  async function render(over: Partial<Quote> = {}) {
    const { default: QuotePage } = await import('@/pages/QuotePage');
    function Harness() {
      const [quotes, setQuotes] = useState<Quote[]>([{ id: 'DEV-0121', subject: 'Fibre', client: 'ORA', issued: '2026-11-28', valid: '2026-12-10', expSoon: true, amount: 1_400_000, status: 'sent', ...over }]);
      app.quotes = quotes;
      app.setQuotes = setQuotes as (u: unknown) => void;
      return h(Routes, null, h(Route, { path: '/quotes/:id', element: h(QuotePage) }));
    }
    await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/quotes/DEV-0121'] }, h(Harness))); });
  }
  const card = () => [...host.querySelectorAll('.rail-card')].find(c => c.textContent?.includes('Statut'))!;
  const btn = (label: string) => [...card().querySelectorAll('button')].find(b => b.textContent?.trim() === label);

  it('says how long the quote waits, and records the answer with « Annuler »', async () => {
    await render();
    expect(card().querySelector('.qp-status-line')?.textContent).toBe('Émis il y a 9 j · sans réponse · expire dans 3 j (10 décembre)');
    expect(card().querySelector('.qp-amount')?.textContent).toMatch(/^Montant estimé \d/);
    expect(card().querySelector('.status-pill')).toBeNull();
    expect(card().textContent).toContain('Réponse du client');
    await act(async () => { btn('Accepté')!.click(); });
    // The page names the quote: the narrow card’s line does not repeat it
    expect(card().querySelector('.confirm-line')?.textContent).toContain('Marqué accepté');
    expect(btn('Accepté')).toBeUndefined();
    expect(card().querySelector('.qp-status-line')?.textContent).toBe('Émis il y a 9 j · accepté · à facturer');
    await act(async () => { btn('Annuler')!.click(); });
    expect(card().querySelector('.confirm-line')).toBeNull();
    expect(btn('Refusé')).toBeDefined();
  });

  it('shows the quote’s amount, as the list does, even with no line loaded (Q1)', async () => {
    await render();
    expect(card().querySelector('.qp-amount b')?.textContent?.replace(/\s/g, ' ')).toBe('1 400 000 F CFA');
  });

  it('confirms « Copier le lien » on the button itself, with no toast (Q2)', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(2026, 11, 7, 10));
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await render();
    const copyBtn = () => [...host.querySelectorAll('button')].find(b => /Copier le lien|Lien copié/.test(b.textContent ?? ''))!;
    await act(async () => { copyBtn().click(); });
    expect(writeText).toHaveBeenCalled();
    expect(copyBtn().textContent?.trim()).toBe('Lien copié');
    const { LINK_COPIED_MS } = await import('@/pages/QuotePage');
    await act(async () => { vi.advanceTimersByTime(LINK_COPIED_MS); });
    expect(copyBtn().textContent?.trim()).toBe('Copier le lien');
  });

  it('reads a sent quote past its date as « Expiré », with its date in red, as the list does (Q6, Q7)', async () => {
    await render({ valid: '2026-12-01' });
    const pill = host.querySelector('.pp-status');
    expect(pill?.textContent).toBe('Expiré');
    expect(pill?.className).toContain('sq-expired');
    expect(host.querySelector('.pp-meta-grid .v.due')).not.toBeNull();
  });

  it('keeps « Envoyé » on a sent quote still valid, and writes « Valide jusqu’au » with a typographic apostrophe (Q8)', async () => {
    await render();
    expect(host.querySelector('.pp-status')?.className).toContain('sq-sent');
    expect(host.querySelector('.pp-status')?.textContent).toBe('Envoyé');
    expect(host.querySelector('.pp-meta-grid .v.due')).toBeNull();
    expect(host.textContent).toContain('Valide jusqu’au');
    expect(host.textContent).not.toContain("jusqu'au");
  });

  it('offers no answer to an observer', async () => {
    app.role = 'observer';
    await render();
    expect(btn('Accepté')).toBeUndefined();
  });
});
