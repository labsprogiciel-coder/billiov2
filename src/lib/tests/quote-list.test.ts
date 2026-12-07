// @vitest-environment jsdom
// The Devis list, lot 3: urgency groups, the « valide jusqu’au » line, the row's icon
// buttons, and « Accepté / Refusé » in one click with its green line and « Annuler ».
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Quote } from '@/lib/schemas';

const state = vi.hoisted(() => ({
  setStatus: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  download: vi.fn(async () => {}),
  showToast: vi.fn(),
  initial: [] as Quote[],
  quotes: [] as Quote[],
}));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/api/quotes', async () => {
  const real = await vi.importActual<typeof import('@/lib/api/quotes')>('@/lib/api/quotes');
  return { ...real, setQuoteStatus: state.setStatus };
});
vi.mock('@/lib/use-quote-pdf', () => ({ useQuotePdf: () => ({ download: state.download, downloading: null, ready: true }) }));
vi.mock('@/lib/use-team', () => ({ useTeam: () => [] }));
vi.mock('@/lib/use-reassign', () => ({ useReassign: () => ({ reassign: async () => true, busy: false }) }));
// The quotes live in a real state, so an answer moves the row as in the app
let setQuotesRef: ((u: Quote[] | ((p: Quote[]) => Quote[])) => void) | null = null;
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    quotes: state.quotes, invoices: [], setQuotes: (u: Quote[] | ((p: Quote[]) => Quote[])) => setQuotesRef?.(u),
    clientsMap: { SOF: { name: 'SOFITEX', city: '', av: 'av-a' }, ORA: { name: 'Orange Burkina', city: '', av: 'av-a' } },
    userId: 'u-1', userRole: 'admin', orgId: 'org-1', orgSettings: { name: 'Billio' },
    showToast: state.showToast, setActivity: vi.fn(),
  }),
}));

const quote = (id: string, client: string, status: Quote['status'], amount: number, valid: string, issued = '2026-11-28'): Quote =>
  ({ id, subject: 'Prestations', client, issued, valid, expSoon: false, amount, status });

let root: Root;
let host: HTMLDivElement;

async function render(props: Partial<Record<string, unknown>> = {}) {
  const { default: QuoteList } = await import('@/components/sales/QuoteList');
  function Harness() {
    const [quotes, setQuotes] = useState(state.initial);
    state.quotes = quotes;
    setQuotesRef = setQuotes;
    return h(QuoteList, {
      writable: true, deletable: true, onOpen: () => {}, onConvert: () => {}, onDuplicate: () => {}, onDelete: () => {}, duplicating: false, ...props,
    });
  }
  await act(async () => { root.render(h(MemoryRouter, null, h(Harness))); });
}
const groupOf = (text: string) => {
  const row = [...host.querySelectorAll('tbody tr')].find(tr => tr.textContent?.includes(text));
  return row?.closest('tbody')?.querySelector('.dt-group-label')?.textContent;
};
const button = (ref: string, label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="Actions pour ${ref}"] [aria-label^="${label}"]`);
const rowButtons = (ref: string) => [...host.querySelectorAll(`[aria-label="Actions pour ${ref}"] > button, [aria-label="Actions pour ${ref}"] > .dt-menu-root > button`)]
  .map(b => b.getAttribute('aria-label'));
/** Opens the row's « ⋯ » and gives its items' text. */
const openMore = (ref: string) => {
  act(() => button(ref, 'Autres actions')!.click());
  return [...host.querySelectorAll(`[aria-label="Actions pour ${ref}"] [role="menuitem"]`)].map(b => b.textContent);
};
const menuItem = (ref: string, text: string) => [...host.querySelectorAll<HTMLButtonElement>(`[aria-label="Actions pour ${ref}"] [role="menuitem"]`)]
  .find(b => b.textContent === text)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 11, 7, 10));
  state.initial = [
    quote('DEV-0123', 'ORA', 'sent', 600_000, '2026-12-11'),
    quote('DEV-0121', 'ORA', 'sent', 1_400_000, '2026-12-10'),
    quote('DEV-0118', 'SOF', 'sent', 1_800_000, '2026-12-20'),
    quote('DEV-0109', 'SOF', 'accepted', 2_300_000, '2026-12-28'),
    quote('DEV-0124', 'SOF', 'draft', 950_000, '2026-12-28'),
    quote('DEV-0100', 'SOF', 'invoiced', 500_000, '2026-11-01'),
    quote('DEV-0099', 'ORA', 'sent', 400_000, '2026-11-30'),
  ];
  state.setStatus.mockReset().mockResolvedValue(undefined);
  state.showToast.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('QuoteList (lot 3)', () => {
  it('lists what waits first, expiring soonest first, « Terminés » folded', async () => {
    await render();
    const labels = [...host.querySelectorAll('.dt-group-label')].map(e => e.textContent);
    expect(labels).toEqual(['À facturer', 'Sans réponse', 'Brouillons', 'Terminés']);
    const waiting = [...host.querySelectorAll('tbody.dt-group')][1].querySelectorAll('.dt-ref');
    expect([...waiting].map(e => e.textContent)).toEqual(['DEV-0121', 'DEV-0123', 'DEV-0118']);
    // Folded: the invoiced one and the one past its date
    expect(host.textContent).not.toContain('DEV-0100');
    expect(host.textContent).not.toContain('DEV-0099');
    expect(host.textContent).toContain('2 devis facturés, refusés ou expirés · repliés');
    const chips = [...host.querySelectorAll('.dt-chip')].map(e => e.childNodes[0]?.textContent?.trim());
    expect(chips).toEqual(['Tous', 'À facturer', 'Sans réponse', 'Brouillons', 'Terminés']);
  });

  it('gives each figure and each date its context', async () => {
    await render();
    const text = host.textContent ?? '';
    expect(text).toContain('3 devis · dont 2 expirent sous 7 j');
    expect(text).toContain('Acceptés à facturer');
    expect(text).toContain('sur 3 devis décidés');
    const red = [...host.querySelectorAll('.dt-sub.dt-late')].map(e => e.textContent);
    expect(red).toEqual(['expire dans 3 j']);
    expect(text).toContain('expire dans 4 j');
  });

  it('shows Accepté and Refusé on a sent quote, the rest in « ⋯ »; « Facturer » on an accepted one', async () => {
    await render();
    // 3 buttons at most in a row (board « Icônes d’action »)
    expect(rowButtons('DEV-0121')).toEqual(['Marquer accepté', 'Marquer refusé', 'Autres actions']);
    expect(button('DEV-0121', 'Marquer accepté')!.className).toBe('ib-btn tone-pay');
    expect(button('DEV-0121', 'Marquer refusé')!.className).toBe('ib-btn tone-danger');
    expect(button('DEV-0121', 'Autres actions')!.getAttribute('aria-haspopup')).toBe('menu');
    // Full labels, coloured icons, Supprimer last after a divider
    expect(openMore('DEV-0121')).toEqual(['Relancer', 'Facturer', 'Télécharger le PDF', 'Supprimer']);
    const tones = [...host.querySelectorAll('[role="menuitem"] .dt-mi-ico')].map(e => e.className.replace('dt-mi-ico ', ''));
    expect(tones).toEqual(['tone-warn', 'tone-brand', 'tone-neutral', 'tone-danger']);
    expect(menuItem('DEV-0121', 'Supprimer').className).toBe('dt-mi danger dt-mi-sep');
    act(() => menuItem('DEV-0121', 'Télécharger le PDF').click());
    expect(state.download).toHaveBeenCalledWith('DEV-0121');
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(button('DEV-0109', 'Marquer accepté')).toBeNull();
    expect(host.querySelector('[aria-label="Facturer le devis DEV-0109"]')).not.toBeNull();
  });

  it('keeps the 3 actions of a draft visible, Supprimer after a separator', async () => {
    await render();
    expect(rowButtons('DEV-0124')).toEqual(['Modifier', 'PDF', 'Supprimer']);
    expect(button('DEV-0124', 'Modifier')!.className).toBe('ib-btn tone-brand');
    expect(button('DEV-0124', 'PDF')!.className).toBe('ib-btn tone-neutral');
    expect(button('DEV-0124', 'Supprimer')!.className).toBe('ib-btn tone-danger');
    expect(button('DEV-0124', 'Supprimer')!.previousElementSibling!.className).toBe('ib-sep');
  });

  it('leaves Supprimer out for who may not delete, still 3 buttons at most', async () => {
    await render({ deletable: false });
    expect(rowButtons('DEV-0121')).toEqual(['Marquer accepté', 'Marquer refusé', 'Autres actions']);
    expect(openMore('DEV-0121')).toEqual(['Relancer', 'Facturer', 'Télécharger le PDF']);
    expect(rowButtons('DEV-0124')).toEqual(['Modifier', 'PDF']);
  });

  it('invoices a sent quote straight from its row', async () => {
    const onConvert = vi.fn();
    await render({ onConvert });
    openMore('DEV-0121');
    act(() => menuItem('DEV-0121', 'Facturer').click());
    expect(onConvert).toHaveBeenCalledWith(expect.objectContaining({ id: 'DEV-0121' }));
  });

  it('marks a quote accepted in one click, keeps the row in place 8 s, then moves it to « À facturer »', async () => {
    await render();
    await act(async () => { button('DEV-0118', 'Marquer accepté')!.click(); });
    expect(state.setStatus).toHaveBeenCalledWith('org-1', 'DEV-0118', 'accepted', ['sent']);
    const line = host.querySelector('.confirm-line');
    expect(line?.textContent).toContain('DEV-0118 · SOFITEX marqué accepté');
    expect(groupOf('marqué accepté')).toBe('Sans réponse');
    await act(async () => { vi.advanceTimersByTime(8_100); });
    expect(host.querySelector('.confirm-line')).toBeNull();
    expect(groupOf('DEV-0118')).toBe('À facturer');
    expect(host.querySelector('[aria-label="Facturer le devis DEV-0118"]')).not.toBeNull();
  });

  it('« Annuler » sets the quote back to « Envoyé »', async () => {
    await render();
    await act(async () => { button('DEV-0121', 'Marquer refusé')!.click(); });
    expect(host.querySelector('.confirm-line')?.textContent).toContain('DEV-0121 · Orange Burkina marqué refusé');
    const undo = [...host.querySelectorAll<HTMLButtonElement>('.confirm-undo')].find(b => b.textContent === 'Annuler')!;
    await act(async () => { undo.click(); });
    expect(state.setStatus).toHaveBeenLastCalledWith('org-1', 'DEV-0121', 'sent', ['declined']);
    expect(host.querySelector('.confirm-line')).toBeNull();
    expect(groupOf('DEV-0121')).toBe('Sans réponse');
    expect(state.quotes.find(q => q.id === 'DEV-0121')?.status).toBe('sent');
  });

  it('leaves the row as it was when the answer could not be saved', async () => {
    state.setStatus.mockRejectedValueOnce(new Error('network'));
    await render();
    await act(async () => { button('DEV-0121', 'Marquer accepté')!.click(); });
    expect(host.querySelector('.confirm-line')).toBeNull();
    expect(state.showToast).toHaveBeenCalledWith(expect.stringContaining('n’a pas pu être enregistrée'), true);
    expect(groupOf('DEV-0121')).toBe('Sans réponse');
  });

  it('shows no answer buttons to a reader', async () => {
    await render({ writable: false, deletable: false });
    expect(button('DEV-0121', 'Marquer accepté')).toBeNull();
    expect(button('DEV-0121', 'PDF')).not.toBeNull();
    expect(host.querySelector('[aria-label="Facturer le devis DEV-0109"]')).toBeNull();
  });
});
