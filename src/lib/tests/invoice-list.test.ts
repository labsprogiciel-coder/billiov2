// @vitest-environment jsdom
// The Factures list, lot 2: urgency groups, two-line cells, the strip of the month,
// the row's icon buttons and the green line that keeps the row in place.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoice, Payment } from '@/lib/schemas';

const state = vi.hoisted(() => ({
  invoices: [] as Invoice[],
  payments: [] as Payment[],
  open: vi.fn(),
  remindOpen: vi.fn(),
  confirmed: null as string | null,
  lines: vi.fn(),
  restore: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    invoices: state.invoices, payments: state.payments,
    setInvoices: (f: (prev: Invoice[]) => Invoice[]) => { state.invoices = f(state.invoices); },
    clientsMap: { KAB: { name: 'Ets Kaboré', city: '', av: 'av-a' }, SON: { name: 'SONABEL', city: '', av: 'av-a', withholdingScenario: 'resident-with-ifu' } },
    orgSettings: { taxRegime: 'RNI' },
    userId: 'u-1', userRole: 'admin', orgId: 'org-1', modules: {}, plan: 'business',
  }),
}));
vi.mock('@/lib/api/line-items', () => ({ fetchLineItems: state.lines }));
vi.mock('@/lib/api/invoices', () => ({ restoreInvoiceDraft: state.restore, dbToInvoice: (r: unknown) => r }));
vi.mock('@/lib/use-credit-notes', () => ({ useCreditNotes: () => [], useCreditNoteDrafts: () => [] }));
vi.mock('@/lib/use-team', () => ({ useTeam: () => [] }));
vi.mock('@/lib/use-reassign', () => ({ useReassign: () => ({ reassign: async () => true, busy: false }) }));
vi.mock('@/lib/use-payment-flow', async () => {
  const { createElement } = await import('react');
  const conf = () => state.confirmed ? [{ invoiceId: state.confirmed, paymentId: 'p1' }] : [];
  return {
    usePaymentFlow: () => ({
      open: state.open, openPicker: vi.fn(), close: vi.fn(), isOpen: false, dialog: null, dismiss: vi.fn(),
      confirmations: conf(),
      confirmation: (id: string) => conf().find(c => c.invoiceId === id),
      renderConfirm: (id: string) => id === state.confirmed ? createElement('div', { className: 'confirm-line' }, 'Paiement enregistré', createElement('button', null, 'Annuler')) : null,
    }),
  };
});
vi.mock('@/lib/use-reminder-flow', () => ({
  useReminderFlow: () => ({
    open: state.remindOpen, close: vi.fn(), isOpen: false, preparing: null, dialog: null,
    confirmations: [], confirmation: () => undefined, renderConfirm: () => null, dismiss: vi.fn(),
  }),
}));

const inv = (id: string, number: string, client: string, status: Invoice['status'], amount: number, due: string, issued = '2026-11-02'): Invoice =>
  ({ id, number, subject: 'Travaux', client, issued, due, amount, status, discountPct: 0 });
const pay = (invId: string, amount: number, date = '2026-12-02'): Payment =>
  ({ id: `P-${invId}`, date, client: 'KAB', inv: invId, method: 'momo', ref: '', amount, status: 'completed', source: 'manual' });

let root: Root;
let host: HTMLDivElement;

async function render(extra: { trashed?: Invoice; onOpen?: (id: string) => void } = {}) {
  const { default: InvoiceList } = await import('@/components/sales/InvoiceList');
  await act(async () => {
    root.render(h(MemoryRouter, null, h(InvoiceList, { writable: true, onOpen: () => {}, onDownload: () => {}, downloading: false, ...extra })));
  });
}
const groupOf = (text: string) => {
  const row = [...host.querySelectorAll('tbody tr')].find(tr => tr.textContent?.includes(text));
  return row?.closest('tbody')?.querySelector('.dt-group-label')?.textContent;
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 7, 10));
  state.invoices = [
    inv('a', 'FAC-0142', 'KAB', 'overdue', 200_000, '2026-12-01'),
    inv('b', 'FAC-0118', 'KAB', 'overdue', 800_000, '2026-11-03'),
    inv('c', 'FAC-0131', 'SON', 'overdue', 1_200_000, '2026-11-25'),
    inv('d', 'FAC-0145', 'SON', 'pending', 750_000, '2026-12-13', '2026-12-03'),
    inv('e', 'FAC-0146', 'SON', 'pending', 380_000, '2027-01-05', '2026-12-05'),
    inv('f', '', 'SON', 'draft', 920_000, '2027-01-05'),
    inv('g', 'FAC-0140', 'SON', 'paid', 500_000, '2026-11-20'),
  ];
  state.payments = [pay('c', 750_000), pay('g', 500_000, '2026-11-04')];
  state.open.mockReset();
  state.remindOpen.mockReset();
  state.lines.mockReset();
  state.lines.mockResolvedValue([{ qty: 1, price: 1_000_000 }]);
  state.confirmed = null;
  state.restore.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('InvoiceList (lot 2)', () => {
  it('lists what waits first, the oldest late invoice on top, « Réglé » folded', async () => {
    await render();
    const labels = [...host.querySelectorAll('.dt-group-label')].map(e => e.textContent);
    expect(labels).toEqual(['En retard', 'À échéance sous 7 j', 'En attente', 'Brouillons', 'Réglé']);
    const refs = [...host.querySelectorAll('tbody.dt-group')][0].querySelectorAll('.dt-ref');
    expect([...refs].map(e => e.textContent)).toEqual(['FAC-0118', 'FAC-0131', 'FAC-0142']);
    expect(host.textContent).not.toContain('FAC-0140');
    const chips = [...host.querySelectorAll('.dt-chip')].map(e => e.childNodes[0]?.textContent?.trim());
    expect(chips).toEqual(['Tous', 'En retard', 'À échéance', 'En attente', 'Brouillons', 'Payées']);
  });

  it('gives each figure its context', async () => {
    await render();
    const text = host.textContent ?? '';
    expect(text).toContain('Facturé ce mois');
    expect(text).toContain('il y a 34 j');
    expect(text).toContain('dans 6 j');
    expect(text).toContain('sur 1 200 000 · 63 % payé');
    expect(text).toContain('la plus ancienne : 34 j (Ets Kaboré)');
    expect(host.querySelector('.dt-foot')?.textContent).toContain('dont 1 450 000 en retard');
  });

  it('opens the payment dialog for the row, with what is left to pay', async () => {
    await render();
    const btn = host.querySelector<HTMLButtonElement>('[aria-label="Actions pour FAC-0131"] [aria-label="Encaisser"]');
    await act(async () => btn!.click());
    expect(state.lines).toHaveBeenCalledWith('org-1', { invoiceId: 'c' });
    // With the « Retenues » the invoice page gives: VAT, net amount and the client's scenario
    expect(state.open).toHaveBeenCalledWith(expect.objectContaining({
      id: 'c', ref: 'FAC-0131', clientName: 'SONABEL', balance: 450_000,
      withholding: { chargesVat: true, vatAmount: 180_000, netHT: 1_000_000, scenario: 'resident-with-ifu' },
    }));
    const remind = host.querySelector<HTMLButtonElement>('[aria-label="Actions pour FAC-0131"] [aria-label="Relancer"]');
    act(() => remind!.click());
    expect(state.remindOpen).toHaveBeenCalledWith('c');
    // A paid invoice only offers its PDF
    expect(host.querySelector('[aria-label="Actions pour FAC-0140"] [aria-label="Encaisser"]')).toBeNull();
  });

  it('keeps a paid row in its group while its green line shows', async () => {
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Actions pour FAC-0118"] [aria-label="Encaisser"]')!.click());
    // Saved: the invoice is paid, the line shows
    state.invoices = state.invoices.map(i => i.id === 'b' ? { ...i, status: 'paid' } : i);
    state.payments = [...state.payments, pay('b', 800_000)];
    state.confirmed = 'b';
    await render();
    expect(groupOf('Paiement enregistré')).toBe('En retard');
    // Time is up: the row moves to « Réglé » (folded)
    state.confirmed = null;
    await render();
    expect(host.textContent).not.toContain('FAC-0118');
  });

  describe('a draft just deleted', () => {
    const draft = inv('z', '', 'KAB', 'draft', 236_000, '2027-01-10', '2026-12-06');
    const line = () => host.querySelector<HTMLElement>('.inv-confirm .confirm-line');

    it('keeps its row in « Brouillons » as a green line, and a click on it opens nothing', async () => {
      const onOpen = vi.fn();
      await render({ trashed: draft, onOpen });
      expect(line()?.textContent).toContain('Brouillon supprimé');
      expect(line()?.textContent).toContain('Ets Kaboré · 236\u00a0000\u00a0F\u00a0CFA');
      expect(groupOf('Brouillon supprimé')).toBe('Brouillons');
      act(() => { line()!.closest('tr')!.click(); });
      expect(onOpen).not.toHaveBeenCalled();
    });

    it('« Annuler » takes it back from the trash, in the list', async () => {
      state.restore.mockResolvedValue(draft);
      await render({ trashed: draft });
      const undo = [...line()!.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!;
      await act(async () => { undo.click(); });
      expect(state.restore).toHaveBeenCalledWith('org-1', 'z');
      expect(state.invoices.some(i => i.id === 'z')).toBe(true);
      await render({ trashed: draft });
      expect(line()).toBeNull();
    });

    it('shows why « Annuler » failed', async () => {
      state.restore.mockRejectedValue(Object.assign(new Error('invoice_not_found'), { code: 'P0002' }));
      await render({ trashed: draft });
      const undo = [...line()!.querySelectorAll('button')].find(b => b.textContent === 'Annuler')!;
      await act(async () => { undo.click(); });
      expect(line()?.textContent).toContain('Ce brouillon ne peut plus être rétabli.');
      expect(state.invoices.some(i => i.id === 'z')).toBe(false);
    });

    it('goes after 8 s', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      vi.setSystemTime(new Date(2026, 11, 7, 10));
      await render({ trashed: draft });
      expect(line()).not.toBeNull();
      await act(async () => { vi.advanceTimersByTime(8_100); });
      expect(line()).toBeNull();
      expect(host.textContent).not.toContain('Brouillon supprimé');
      expect(state.restore).not.toHaveBeenCalled();
    });
  });
});
