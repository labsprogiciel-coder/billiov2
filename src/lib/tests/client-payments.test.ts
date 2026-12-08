// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvoiceRow } from '@/lib/sales-tables';
import type { Invoice, Payment } from '@/lib/schemas';
import type { ClientRow } from '@/lib/client-table';

// The « Paiements · 6 derniers mois » block of the client record (lot 2): its figures with their context
// line, the stacked bars with each month's invoices, and the record's icon bar (Nouvelle facture, Encaisser,
// Relancer, Modifier) that runs the shared flows.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/api/worker-auth', () => ({ authHeaders: async () => ({}) }));
vi.mock('@/components/owner/OwnerControls', () => ({ OwnerLine: () => null }));

const flows = vi.hoisted(() => ({
  pay: { open: vi.fn(), openPicker: vi.fn(), confirmations: [] as { invoiceId: string }[], renderConfirm: vi.fn(), dismiss: vi.fn(), dialog: null },
  remind: { open: vi.fn(), preparing: null as string | null, confirmations: [] as { invoiceId: string }[], renderConfirm: vi.fn(), dismiss: vi.fn(), dialog: null },
}));
vi.mock('@/lib/use-payment-flow', () => ({ usePaymentFlow: () => flows.pay }));
vi.mock('@/lib/use-reminder-flow', () => ({ useReminderFlow: () => flows.remind }));
vi.mock('@/lib/use-credit-notes', () => ({ useCreditNotes: () => [] }));
const app = vi.hoisted(() => ({
  orgId: 'org-1', orgSettings: { name: 'Billio SARL', paymentTerms: 'Net 30 jours' },
  userRole: 'admin', userId: 'u1',
  invoices: [] as Invoice[], payments: [] as Payment[],
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));

import { barLabel, clientPayments, lastMonths, millions } from '@/lib/client-payments';
import ClientPayments from '@/components/contacts/ClientPayments';
import ClientRecordPanel from '@/components/contacts/ClientRecordPanel';

const TODAY = '2026-12-07';
const row = (id: string, status: InvoiceRow['status'], amount: number, paid: number, balance: number, issued: string, due: string): InvoiceRow =>
  ({ id, number: `FAC-${id}`, client: 'KB', status, amount, paid, balance, issued, due, subject: '', discountPct: 0 });
const pay = (inv: string, amount: number, date: string): Payment =>
  ({ id: `p-${inv}-${date}`, inv, client: 'KB', amount, date, status: 'completed', method: 'cash', ref: '', source: 'manual' });

const ROWS: InvoiceRow[] = [
  row('0041', 'paid', 600_000, 600_000, 0, '2026-11-02', '2026-12-02'),
  row('0047', 'pending', 200_000, 0, 200_000, '2026-11-15', '2026-12-15'),
  row('0049', 'overdue', 200_000, 0, 200_000, '2026-11-01', '2026-12-01'),
  row('0030', 'paid', 400_000, 400_000, 0, '2026-08-10', '2026-09-09'),
  row('0010', 'paid', 900_000, 900_000, 0, '2026-03-01', '2026-03-31'),
  row('0099', 'draft', 50_000, 0, 0, '2026-12-01', '2026-12-31'),
];
const PAYMENTS: Payment[] = [
  pay('0041', 600_000, '2026-11-23'),
  pay('0030', 400_000, '2026-09-01'),
  pay('0010', 900_000, '2026-04-01'),
  { ...pay('0010', 1_000_000, '2025-05-01') },
];
const FIGS = { balance: 400_000, lateBalance: 200_000, avgDaysToPay: 23.6 };

describe('clientPayments', () => {
  it('shows the last 6 months up to this one, oldest first', () => {
    expect(lastMonths(TODAY)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(lastMonths('2026-02-28', 3)).toEqual(['2025-12', '2026-01', '2026-02']);
  });

  it('writes amounts as on the board: « 0,6 M », « 1,0 M », small ones in full', () => {
    expect(millions(600_000)).toBe('0,6 M');
    expect(millions(1_000_000)).toBe('1,0 M');
    expect(millions(45_000)).toMatch(/^45\s000$/);
  });

  it('gives each figure its context line', () => {
    const { figures: [received, due, delay] } = clientPayments(ROWS, PAYMENTS, FIGS, 30, TODAY);
    // 1,9 M received this year against 1,0 M at the same date last year
    expect(received).toMatchObject({ label: 'Reçu 2026', value: '1,9 M', delta: { text: '+90 %', tone: 'good' }, note: 'vs 2025' });
    expect(due).toMatchObject({ label: 'À encaisser', value: '0,4 M', late: true, note: 'dont 0,2 M en retard', noteLate: true });
    expect(delay).toMatchObject({ label: 'Paie en', value: '24 j', note: 'échéance 30 j' });
  });

  it('says when nothing is late, nothing is due, nothing came last year, or no terms are known', () => {
    const { figures: [received, due, delay] } = clientPayments(ROWS, PAYMENTS.slice(0, 3), { balance: 0, lateBalance: 0, avgDaysToPay: null }, null, TODAY);
    expect(received.delta).toBeUndefined();
    expect(received.note).toBe('rien en 2025');
    expect(due).toMatchObject({ late: false, note: 'tout est réglé' });
    expect(delay).toMatchObject({ value: '—', note: 'aucun règlement' });
    expect(clientPayments(ROWS, PAYMENTS, { ...FIGS, lateBalance: 0 }, 0, TODAY).figures[1].note).toBe('rien en retard');
    expect(clientPayments(ROWS, PAYMENTS, FIGS, 0, TODAY).figures[2].note).toBe('à réception');
  });

  it('stacks each month’s invoices by state, with their line for the tooltip', () => {
    const { months } = clientPayments(ROWS, PAYMENTS, FIGS, 30, TODAY);
    const nov = months[4];
    expect(nov).toMatchObject({ short: 'Nov', long: 'Novembre', total: 1_000_000, paid: 600_000, waiting: 200_000, late: 200_000 });
    expect(nov.invoices.map(i => `${i.ref} · ${i.amount} · ${i.text}`)).toEqual([
      'FAC-0049 · 0,2 M · retard 6 j',
      'FAC-0041 · 0,6 M · payée 21 j',
      'FAC-0047 · 0,2 M · due 15/12',
    ]);
    expect(months[1]).toMatchObject({ short: 'Août', paid: 400_000 });
    // Drafts are not invoices yet
    expect(months[5].invoices).toEqual([]);
    expect(barLabel(months[5])).toBe('Décembre : aucune facture');
    expect(barLabel(nov)).toContain('Novembre : 1,0 M. FAC-0049, 0,2 M, retard 6 j');
  });
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('ClientPayments', () => {
  const data = clientPayments(ROWS, PAYMENTS, FIGS, 30, TODAY);

  it('shows the three figures, one line each, and a centred legend', () => {
    act(() => { root.render(h(ClientPayments, { data })); });
    expect(host.querySelector('h3')!.textContent).toBe('Paiements · 6 derniers mois');
    const notes = [...host.querySelectorAll('.cp-note')].map(n => n.textContent);
    expect(notes).toEqual(['+90 % vs 2025', 'dont 0,2 M en retard', 'échéance 30 j']);
    expect(host.querySelector('.cp-value.late')!.textContent).toBe('0,4 M');
    expect(host.querySelector('.cp-legend')!.textContent).toBe('PayéEn attenteEn retard');
  });

  it('lists a month’s invoices when its bar gets the keyboard focus, and hides them on Escape', () => {
    act(() => { root.render(h(ClientPayments, { data })); });
    const bars = host.querySelectorAll<HTMLButtonElement>('.cp-bar');
    expect(bars).toHaveLength(6);
    expect(bars[4].getAttribute('aria-label')).toContain('Novembre : 1,0 M.');
    act(() => { bars[4].focus(); });
    const tip = host.querySelector('[role="tooltip"]')!;
    expect(tip.textContent).toContain('Novembre · 1,0 M');
    expect(tip.textContent).toContain('FAC-0047 · 0,2 M · due 15/12');
    expect(bars[4].getAttribute('aria-describedby')).toBe(tip.id);
    // Second half: the tooltip opens to the left of the bar
    expect((tip as HTMLElement).style.right).not.toBe('');
    act(() => { bars[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('shows the confirmation lines it is given at the top', () => {
    act(() => { root.render(h(ClientPayments, { data, confirmations: h('p', { className: 'probe' }, 'ok') })); });
    expect(host.querySelector('.cp-confirms .probe')).not.toBeNull();
  });
});

describe('ClientRecordPanel actions', () => {
  const client = {
    code: 'KB', av: 'av-a', name: 'KOSSI BTP', contact: '', email: '', phone: '', city: '', status: 'active', clientType: 'PM',
    invoices: 5, billed: 0, invoicedYear: 0, invoicedAll: 0, paid: 0, balance: 400_000, late: true, lateBalance: 200_000,
    openInvoices: 2, avgDaysToPay: 24,
  } as unknown as ClientRow;
  const docs = { invoices: [], quotes: [], invoiceCount: 0, quoteCount: 0 };
  const onEdit = vi.fn();

  beforeEach(() => {
    app.userRole = 'admin';
    app.invoices = ROWS.map(r => ({ ...r }) as Invoice);
    app.payments = PAYMENTS;
  });

  function render() {
    act(() => {
      root.render(h(MemoryRouter, null, h(ClientRecordPanel, { client, docs, onEdit, onDelete: vi.fn(), onClose: vi.fn() })));
    });
  }
  const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.ib-btn')].find(b => b.getAttribute('aria-label')?.startsWith(name))!;

  it('puts the actions on the name line, with the late invoices on « Relancer »', () => {
    render();
    const labels = [...host.querySelectorAll('.cr-head .ib-btn')].map(b => b.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Nouvelle facture', 'Enregistrer un encaissement', 'Relancer · 1 facture en retard', 'Autres actions pour KOSSI BTP',
    ]);
    // Modifier and Supprimer sit in « ⋯ »
    act(() => { (host.querySelector('[aria-label="Autres actions pour KOSSI BTP"]') as HTMLButtonElement).click(); });
    expect([...host.querySelectorAll('[role="menuitem"]')].map(b => b.textContent?.trim())).toEqual(['Modifier le client', 'Supprimer le client']);
    expect(host.querySelector('.ib-badge')!.textContent).toBe('1');
    expect(host.querySelector('.cr-sub')!.textContent).toBe('PM·Actif');
    // The old figures and buttons are gone
    expect(host.querySelector('.cr-figures')).toBeNull();
    expect(host.querySelector('.cr-actions')).toBeNull();
    expect(host.querySelector('.cp-block')).not.toBeNull();
  });

  it('encaisses from a picker of the client’s open invoices, oldest due first', () => {
    render();
    act(() => { button('Enregistrer un encaissement').click(); });
    expect(flows.pay.openPicker).toHaveBeenCalledTimes(1);
    const list = flows.pay.openPicker.mock.calls[0][0] as { id: string; balance: number; clientName: string }[];
    expect(list.map(i => [i.id, i.balance, i.clientName])).toEqual([['0049', 200_000, 'KOSSI BTP'], ['0047', 200_000, 'KOSSI BTP']]);
  });

  it('opens the dialog on the one invoice when only one is open', () => {
    app.invoices = app.invoices.filter(i => i.id !== '0047');
    render();
    act(() => { button('Enregistrer un encaissement').click(); });
    expect(flows.pay.open).toHaveBeenCalledWith(expect.objectContaining({ id: '0049', ref: 'FAC-0049' }));
  });

  it('reminds the oldest late invoice', () => {
    render();
    act(() => { button('Relancer').click(); });
    expect(flows.remind.open).toHaveBeenCalledWith('0049');
  });

  it('keeps « Encaisser » and « Relancer » in sight but inactive when nothing waits', () => {
    app.invoices = app.invoices.filter(i => i.status === 'paid');
    render();
    expect(button('Enregistrer un encaissement').getAttribute('aria-label')).toBe('Enregistrer un encaissement · Aucune facture à encaisser');
    expect(button('Relancer').getAttribute('aria-label')).toBe('Relancer · Aucune facture en retard');
    act(() => { button('Relancer').click(); });
    expect(flows.remind.open).not.toHaveBeenCalled();
  });

  it('gives « ⋯ » the same tooltip as the other buttons of the name line', () => {
    render();
    const more = host.querySelector('[aria-label="Autres actions pour KOSSI BTP"]')!;
    expect(more.classList.contains('ib-btn')).toBe(true);
    expect(more.querySelector('.ib-tip')!.textContent).toBe('Autres actions');
  });

  it('offers « Passer en Inactif » instead of « Supprimer » for a client with documents, Supprimer last in red otherwise', () => {
    const onDelete = vi.fn();
    const open = () => act(() => { (host.querySelector('[aria-label="Autres actions pour KOSSI BTP"]') as HTMLButtonElement).click(); });
    const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    act(() => { root.render(h(MemoryRouter, null, h(ClientRecordPanel, { client, docs, onEdit, onDelete, onClose: vi.fn(), archiveOnly: true }))); });
    open();
    expect(items().map(b => b.textContent?.trim())).toEqual(['Modifier le client', 'Passer en Inactif']);
    act(() => { items()[1]!.click(); });
    expect(onDelete).toHaveBeenCalledWith('KB');
    // Already inactive: nothing to do there
    act(() => { root.render(h(MemoryRouter, null, h(ClientRecordPanel, { client: { ...client, status: 'inactive' }, docs, onEdit, onDelete, onClose: vi.fn(), archiveOnly: true }))); });
    open();
    expect(items().map(b => b.textContent?.trim())).toEqual(['Modifier le client']);
    open(); // closes it
    act(() => { root.render(h(MemoryRouter, null, h(ClientRecordPanel, { client, docs, onEdit, onDelete, onClose: vi.fn() }))); });
    open();
    expect(items().at(-1)!.classList.contains('danger')).toBe(true);
  });

  it('shows the record’s « Annuler » lines at the top, and a deleted client’s line on the empty panel', () => {
    const onUndo = vi.fn();
    const lines = [
      { id: '1', clientCode: 'KB', where: 'record', text: '«\u00a0KOSSI BTP\u00a0» passé en Inactif', sub: '5\u00a0documents : historique gardé', onUndo, onExpire: () => {} },
      { id: '2', clientCode: 'SH', where: 'record', text: 'Autre client', onUndo, onExpire: () => {} },
      { id: '3', clientCode: 'ZZ', where: 'deleted', text: '«\u00a0ZED\u00a0» supprimé', onUndo, onExpire: () => {} },
    ];
    act(() => { root.render(h(MemoryRouter, null, h(ClientRecordPanel, { client, docs, onEdit, onDelete: vi.fn(), onClose: vi.fn(), lines }))); });
    const texts = () => [...host.querySelectorAll('.confirm-main')].map(e => e.textContent);
    expect(texts()).toEqual(['«\u00a0ZED\u00a0» supprimé', '«\u00a0KOSSI BTP\u00a0» passé en Inactif']);
    // Above the Paiements block, not in a toast
    const head = host.querySelector('.cr-head')!;
    expect(head.nextElementSibling!.querySelector('.confirm-line')).not.toBeNull();
    act(() => { root.render(h(MemoryRouter, null, h(ClientRecordPanel, { client: null, docs, onEdit, onDelete: vi.fn(), onClose: vi.fn(), lines }))); });
    expect(texts()).toEqual(['«\u00a0ZED\u00a0» supprimé']);
    act(() => { (host.querySelector('.confirm-undo') as HTMLButtonElement).click(); });
    expect(onUndo).toHaveBeenCalled();
  });

  it('gives an observer no action on the name line', () => {
    app.userRole = 'observer';
    render();
    expect(host.querySelector('.cr-head .ib-bar')).toBeNull();
    expect(host.querySelector('.cp-block')).not.toBeNull();
  });
});
