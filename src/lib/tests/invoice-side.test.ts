// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoice, Payment } from '@/lib/schemas';

// The invoice page's right rail: the « À faire » box and its call to action, the
// confirmation lines in place (payment in Règlement, reminder in « À faire »), and
// the figures with their grey « sur quoi » line.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/components/owner/OwnerControls', () => ({ OwnerLine: () => null }));
vi.mock('@/components/PaymentLinkCard', () => ({ default: () => null }));
vi.mock('@/lib/api/branding', () => ({ documentImages: vi.fn() }));
vi.mock('@/lib/credit-note-pdf', () => ({ renderCreditNotePdf: vi.fn(), showPdf: vi.fn() }));
vi.mock('@/lib/api/accounting', () => ({ fetchInvoiceEntries: () => Promise.resolve([]) }));
vi.mock('@/lib/api/credit-notes', () => ({ fetchClientCreditNotes: () => Promise.resolve([]), fetchCreditNoteDrafts: () => Promise.resolve([]) }));
vi.mock('@/lib/api/stock', () => ({ fetchInvoiceMovements: () => Promise.resolve([]), fetchStockLevels: () => Promise.resolve({}) }));
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => ({ postable: false, credits: true, writable: true }) }));

const app = vi.hoisted(() => ({
  orgId: 'org-1', invoices: [] as unknown[], payments: [] as unknown[], quotes: [], products: [], activity: [],
  clientsMap: {}, orgSettings: { paymentTerms: 'Net 30 jours' }, invoiceTemplate: {}, showToast: vi.fn(), branding: {},
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));

const { default: InvoiceSide } = await import('@/components/invoice/InvoiceSide');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-07T10:00:00'));
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

const late = { id: 'I1', number: 'FAC-2026-0131', client: 'C-01', subject: 'x', issued: '2026-10-26', due: '2026-11-25', amount: 1_200_000, status: 'overdue' } as Invoice;
const client = { code: 'C-01', name: 'SONABEL' };

async function show(props: Record<string, unknown>) {
  await act(async () => {
    root.render(h(InvoiceSide, {
      invoice: late, total: 1_200_000, paid: 750_000, credited: 0, amountDue: 450_000,
      creditNotes: [], client, vatOnInvoice: true, ...props,
    }));
  });
}
const card = (name: string) => host.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
const buttons = (el: HTMLElement | null) => [...(el?.querySelectorAll('button') ?? [])].map(b => b.textContent);

describe('InvoiceSide', () => {
  beforeEach(() => {
    app.invoices = [late];
    app.payments = [{ id: 'P1', inv: 'I1', client: 'C-01', amount: 750_000, date: '2026-11-10', status: 'completed' } as Payment];
  });

  it('puts « À faire » first for a late invoice, Relancer before Encaisser', async () => {
    const onRemind = vi.fn(), onPay = vi.fn();
    await show({ actions: { onRemind, onPay } });
    const todo = card('À faire')!;
    expect(host.querySelector('section')).toBe(todo);
    expect(todo.className).toContain('late');
    expect(todo.textContent).toContain('En retard de 12');
    expect(todo.textContent).toContain('Échue le 25 nov.');
    expect(buttons(todo)).toEqual(['Relancer', 'Encaisser']);
    expect(todo.querySelector('.btn-primary')?.textContent).toBe('Relancer');
    act(() => { (todo.querySelectorAll('button')[1] as HTMLButtonElement).click(); });
    expect(onPay).toHaveBeenCalledTimes(1);
  });

  it('shows the reminder line in place of the buttons', async () => {
    await show({ actions: { onRemind: vi.fn(), onPay: vi.fn() }, todoConfirm: h('p', { className: 'sent' }, 'Relance préparée pour SONABEL') });
    const todo = card('À faire')!;
    expect(todo.querySelector('.sent')?.textContent).toBe('Relance préparée pour SONABEL');
    expect(buttons(todo)).toEqual([]);
  });

  it('shows a draft’s line (« Brouillon créé ») in place of « Émettre la facture »', async () => {
    const draft = { ...late, id: 'D1', number: undefined, status: 'draft' } as Invoice;
    app.invoices = [draft];
    await show({ invoice: draft, amountDue: 0, paid: 0, actions: { onIssue: vi.fn() } });
    expect(buttons(card('À faire'))).toEqual(['Émettre la facture']);
    await show({ invoice: draft, amountDue: 0, paid: 0, actions: { onIssue: vi.fn() }, todoConfirm: h('p', { className: 'dup' }, 'Brouillon créé') });
    expect(card('À faire')!.querySelector('.dup')?.textContent).toBe('Brouillon créé');
    expect(buttons(card('À faire'))).toEqual([]);
  });

  it('offers to issue a draft', async () => {
    const onIssue = vi.fn();
    await show({ invoice: { ...late, status: 'draft' }, actions: { onIssue } });
    const todo = card('À faire')!;
    expect(todo.textContent).toContain('Brouillon · pas encore émise');
    expect(buttons(todo)).toEqual(['Émettre la facture']);
  });

  it('has no « À faire » once paid, and shows the payment line in Règlement', async () => {
    await show({ invoice: { ...late, status: 'paid' }, paid: 1_200_000, amountDue: 0, paymentConfirm: h('p', { className: 'paid-line' }, 'Paiement enregistré') });
    expect(card('À faire')).toBeNull();
    expect(card('Règlement')!.querySelector('.iv-pay-confirm .paid-line')).not.toBeNull();
    // Settled: « Reste dû 0 », no grey note under it (the green line says « Facture soldée »)
    expect(card('Règlement')!.querySelector('.iv-due dd')?.textContent).toBe('0');
    expect(card('Règlement')!.querySelector('.iv-fig-note')).toBeNull();
  });

  it('gives « Reste dû » and the client figures their context', async () => {
    await show({ actions: {} });
    expect(card('Règlement')!.querySelector('.iv-fig-note')?.textContent).toMatch(/^sur 1.200.000 · en retard de 12.j \(échéance 25 nov\.\)$/);
    const notes = [...card('Client')!.querySelectorAll('.iv-fig-note')].map(n => n.textContent);
    expect(notes[0]).toMatch(/^sur 1 facture ouverte · dont 450.000 en retard$/);
    expect(notes[1]).toMatch(/^aucune facture soldée en 6 mois · vous accordez 30.j$/);
  });

  it('shows no buttons to a read-only user', async () => {
    await show({});
    expect(buttons(card('À faire'))).toEqual([]);
  });
});
