// @vitest-environment jsdom
// The Contacts list, lot 3: urgency groups, two-line cells, the footer, the card
// shown on the avatar (hover, focus, Escape) and its Relancer / Encaisser, and the
// green line that keeps the client's row in place.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientRecord, Invoice, Payment } from '@/lib/schemas';

const state = vi.hoisted(() => ({
  role: 'admin',
  payments: [] as Payment[],
  open: vi.fn(),
  openPicker: vi.fn(),
  remindOpen: vi.fn(),
  confirmed: null as string | null,
}));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    payments: state.payments, userId: 'u-1', userRole: state.role, orgId: 'org-1',
    orgSettings: { name: 'Billio', paymentTerms: 'Net 30 jours' },
  }),
}));
vi.mock('@/lib/use-credit-notes', () => ({ useCreditNotes: () => [] }));
vi.mock('@/lib/use-team', () => ({ useTeam: () => [] }));
vi.mock('@/lib/use-reassign', () => ({ useReassign: () => ({ reassign: async () => true, busy: false }) }));
vi.mock('@/lib/use-payment-flow', async () => {
  const { createElement } = await import('react');
  const conf = () => state.confirmed ? [{ invoiceId: state.confirmed, paymentId: 'p1' }] : [];
  return {
    usePaymentFlow: () => ({
      open: state.open, openPicker: state.openPicker, close: vi.fn(), isOpen: false, dialog: null, dismiss: vi.fn(),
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

const client = (code: string, name: string, over: Partial<ClientRecord> = {}): ClientRecord => ({
  code, av: 'av-a', name, contact: '', email: '', phone: '', city: 'Ouagadougou', invoices: 0, billed: 0, balance: 0, status: 'active', ...over,
});
const inv = (id: string, number: string, cl: string, status: Invoice['status'], amount: number, issued: string, due: string): Invoice =>
  ({ id, number, subject: 'Travaux', client: cl, issued, due, amount, status, discountPct: 0 });

let root: Root;
let host: HTMLDivElement;
let onSelect: ReturnType<typeof vi.fn<(code: string) => void>>;
let invoices: Invoice[];
let clients: ClientRecord[];

async function render() {
  const { default: ClientList } = await import('@/components/contacts/ClientList');
  const { clientRows } = await import('@/lib/client-table');
  const { invoiceRows } = await import('@/lib/sales-tables');
  const invRows = invoiceRows(invoices, state.payments, []);
  const rows = clientRows(clients, invRows, 2026, state.payments, '2026-12-07');
  await act(async () => {
    root.render(h(ClientList, { rows, invoices: invRows, year: 2026, selected: null, onSelect }));
  });
}
const groupOf = (text: string) => {
  const row = [...host.querySelectorAll('tbody tr')].find(tr => tr.textContent?.includes(text));
  return row?.closest('tbody')?.querySelector('.dt-group-label')?.textContent;
};
const avatar = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="Aperçu de ${name}"]`)!;
const card = () => host.querySelector<HTMLElement>('[role="dialog"]');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 11, 7, 10));
  clients = [
    client('LM', 'Librairie Mercure', { city: 'Koudougou' }),
    client('SO', 'SONABHY'),
    client('AT', 'Atelier Tanga'),
    client('KB', 'KOSSI BTP'),
    client('BF', 'Bureau Faso', { status: 'lead', city: '—' }),
  ];
  invoices = [
    inv('s1', 'FAC-2026-0101', 'SO', 'overdue', 800_000, '2026-09-01', '2026-10-01'),
    inv('s2', 'FAC-2026-0120', 'SO', 'overdue', 400_000, '2026-10-01', '2026-11-01'),
    inv('s3', 'FAC-2026-0142', 'SO', 'pending', 1_250_000, '2026-11-28', '2026-12-28'),
    inv('s4', 'FAC-2026-0090', 'SO', 'paid', 1_000_000, '2026-06-01', '2026-07-01'),
    inv('s0', 'FAC-2025-0300', 'SO', 'paid', 2_000_000, '2025-05-01', '2025-06-01'),
    inv('k1', 'FAC-2026-0130', 'KB', 'overdue', 200_000, '2026-10-10', '2026-11-10'),
    inv('a1', 'FAC-2026-0140', 'AT', 'pending', 300_000, '2026-11-20', '2026-12-20'),
    inv('l1', 'FAC-2026-0050', 'LM', 'paid', 400_000, '2026-04-01', '2026-05-01'),
  ];
  state.payments = [
    { id: 'P1', date: '2026-07-11', client: 'SO', inv: 's4', method: 'momo', ref: '', amount: 1_000_000, status: 'completed', source: 'manual' },
    { id: 'P2', date: '2026-04-21', client: 'LM', inv: 'l1', method: 'momo', ref: '', amount: 400_000, status: 'completed', source: 'manual' },
  ];
  state.role = 'admin';
  state.open.mockReset(); state.openPicker.mockReset(); state.remindOpen.mockReset();
  state.confirmed = null;
  onSelect = vi.fn<(code: string) => void>();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('ClientList (lot 3)', () => {
  it('puts the late clients on top, the most late first, then balances, then by name', async () => {
    await render();
    const labels = [...host.querySelectorAll('.dt-group-label')].map(e => e.textContent);
    expect(labels).toEqual(['En retard', 'Avec solde', 'À jour']);
    const names = [...host.querySelectorAll('.cl-cell b')].map(e => e.textContent);
    expect(names).toEqual(['SONABHY', 'KOSSI BTP', 'Atelier Tanga', 'Bureau Faso', 'Librairie Mercure']);
    const sums = [...host.querySelectorAll('.dt-group-sum')].map(e => e.textContent);
    expect(sums).toEqual(['2 clients · 1 400 000 F CFA', '1 client', '2 clients · ordre alphabétique']);
    const chips = [...host.querySelectorAll('.dt-chip')].map(e => e.textContent?.replace(/\s+/g, ' ').trim());
    expect(chips).toEqual(['Tous', 'En retard (2)', 'Avec solde (3)', 'Prospects (1)']);
  });

  it('gives each figure its context', async () => {
    await render();
    const text = host.textContent ?? '';
    expect(text).toContain('dont 1 200 000 en retard · 3 fact.');
    expect(text).toContain('à jour · 1 fact.');
    expect(text).toContain('+73 % vs 2025'); // 3 450 000 against 2 000 000 by the 7 December 2025
    // KOSSI BTP has nothing to compare with in 2025: a grey line, never a bare figure
    const kossi = [...host.querySelectorAll('tbody tr')].find(tr => tr.textContent?.includes('KOSSI BTP'))!;
    expect(kossi.textContent).toContain('rien en 2025');
    expect(host.querySelector('.dt-foot')?.textContent).toContain('Solde dû 2 950 000 F CFA · dont 1 400 000 en retard chez 2 clients');
  });

  it('shows the card on the avatar’s focus, with what the client owes and how it pays', async () => {
    await render();
    expect(card()).toBeNull();
    act(() => avatar('SONABHY').focus());
    const c = card()!;
    expect(avatar('SONABHY').getAttribute('aria-expanded')).toBe('true');
    expect(avatar('SONABHY').getAttribute('aria-describedby')).toBe(c.id);
    const text = c.textContent ?? '';
    expect(text).toContain('SONABHY · Ouagadougou · Actif');
    expect(text).toContain('Solde dû2 450 000F CFAdont 1 200 000 en retard');
    expect(text).toContain('Payé 1 000 000 sur 3 450 000 facturés en 2026');
    expect(text).toContain('Délai moyen 40 j · vous accordez 30 j');
    expect(text).toContain('Dernière facture FAC-2026-0142 · il y a 9 j');
    // Escape closes it and gives the focus back to the avatar
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(avatar('SONABHY'));
  });

  it('keeps the card open when the avatar is clicked (focus on mousedown, then click)', async () => {
    await render();
    act(() => avatar('SONABHY').focus());
    act(() => avatar('SONABHY').click());
    expect(card()?.textContent).toContain('SONABHY');
    expect(avatar('SONABHY').getAttribute('aria-expanded')).toBe('true');
    // The board's two text buttons
    expect([...card()!.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Relancer', '+ Encaissement']);
  });

  it('closes the card on Escape from one of its buttons, and the returned focus does not reopen it', async () => {
    await render();
    act(() => avatar('SONABHY').focus());
    act(() => card()!.querySelector<HTMLButtonElement>('button')!.focus());
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(avatar('SONABHY'));
    expect(avatar('SONABHY').getAttribute('aria-expanded')).toBe('false');
  });

  it('says « rien à encaisser » next to a nil balance', async () => {
    await render();
    act(() => avatar('Librairie Mercure').focus());
    expect(card()!.textContent).toMatch(/0F\sCFArien à encaisser/);
  });

  it('shows the card after a short hover and hides it once the mouse left', async () => {
    await render();
    const wrap = avatar('KOSSI BTP').parentElement!;
    act(() => { wrap.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(card()).toBeNull();
    act(() => { vi.advanceTimersByTime(300); });
    expect(card()?.textContent).toContain('KOSSI BTP');
    act(() => { wrap.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
    act(() => { vi.advanceTimersByTime(200); });
    expect(card()).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('reminds the late invoice due first and cashes the open invoices from the card', async () => {
    await render();
    act(() => avatar('SONABHY').focus());
    const remind = card()!.querySelector<HTMLButtonElement>('[aria-label="Relancer · 2 factures en retard"]')!;
    act(() => remind.click());
    expect(state.remindOpen).toHaveBeenCalledWith('s1');
    expect(card()).toBeNull();
    act(() => { avatar('SONABHY').blur(); avatar('SONABHY').focus(); });
    act(() => card()!.querySelector<HTMLButtonElement>('[aria-label="Encaissement"]')!.click());
    expect(state.openPicker).toHaveBeenCalledWith([
      expect.objectContaining({ id: 's1', balance: 800_000, clientName: 'SONABHY' }),
      expect.objectContaining({ id: 's2' }), expect.objectContaining({ id: 's3' }),
    ]);
    // A single open invoice opens the dialog on it
    act(() => avatar('Atelier Tanga').focus());
    act(() => card()!.querySelector<HTMLButtonElement>('[aria-label="Encaissement"]')!.click());
    expect(state.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1', ref: 'FAC-2026-0140' }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('offers no button to who may not act, and disables what has nothing to do', async () => {
    await render();
    act(() => avatar('Librairie Mercure').focus());
    expect(card()!.querySelector('[aria-label="Relancer · Aucune facture en retard"]')?.getAttribute('aria-disabled')).toBe('true');
    expect(card()!.querySelector('[aria-label="Encaissement · Aucune facture à encaisser"]')?.getAttribute('aria-disabled')).toBe('true');
    state.role = 'observer';
    await render();
    act(() => avatar('SONABHY').focus());
    expect(card()!.querySelector('button')).toBeNull();
  });

  it('keeps a paid client in its group while the green line shows', async () => {
    await render();
    act(() => avatar('KOSSI BTP').focus());
    act(() => card()!.querySelector<HTMLButtonElement>('[aria-label="Encaissement"]')!.click());
    // Saved: the invoice is paid, the line shows
    invoices = invoices.map(i => i.id === 'k1' ? { ...i, status: 'paid' } : i);
    state.payments = [...state.payments, { id: 'P3', date: '2026-12-07', client: 'KB', inv: 'k1', method: 'momo', ref: '', amount: 200_000, status: 'completed', source: 'manual' }];
    state.confirmed = 'k1';
    await render();
    expect(groupOf('Paiement enregistré')).toBe('En retard');
    // A click on the line does not open the record
    act(() => host.querySelector<HTMLElement>('.confirm-line')!.click());
    expect(onSelect).not.toHaveBeenCalled();
    // Time is up: the client moves to « À jour »
    state.confirmed = null;
    await render();
    expect(groupOf('KOSSI BTP')).toBe('À jour');
  });
});
