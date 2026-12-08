// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConfirmRow from '@/components/ConfirmRow';
import type { Invoice, Payment } from '@/lib/schemas';

// The shared « Relancer » flow: the send dialog over the page, the activity entry, and the line
// « Relance préparée pour … » with « Fermer » (ConfirmRow without onUndo).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const m = vi.hoisted(() => ({ notes: vi.fn(), activity: vi.fn(), methods: { lines: [], status: 'ready', online: 'off' } }));
vi.mock('@/lib/api/credit-notes', () => ({ fetchCreditNotes: m.notes }));
vi.mock('@/lib/api/activities', () => ({ createActivity: m.activity }));
vi.mock('@/lib/use-payment-methods', () => ({
  usePaymentMethods: () => m.methods,
  paymentMethodsNotReadyMessage: () => 'Chargement des modes de paiement… réessayez dans un instant.',
}));
const app = vi.hoisted(() => ({
  orgId: 'org-1', orgSettings: { name: 'Billio SARL' },
  invoices: [] as Invoice[], payments: [] as Payment[],
  clientsMap: { 'C-01': { name: 'Kossi BTP', city: 'Ouaga', av: 'av-a', email: 'k@btp.bf', phone: '—' } },
  setActivity: vi.fn(), showToast: vi.fn(),
}));
vi.mock('@/context/AppContext', () => ({ useApp: () => app }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

describe('ConfirmRow without onUndo', () => {
  it('offers « Fermer », which removes the line at once', () => {
    const onExpire = vi.fn();
    act(() => { root.render(h(ConfirmRow, { text: 'Relance préparée pour Kossi BTP', onExpire })); });
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('Fermer');
    act(() => { button.click(); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe('useReminderFlow', async () => {
  const { useReminderFlow } = await import('@/lib/use-reminder-flow');
  let flow: ReturnType<typeof useReminderFlow>;
  const onSent = vi.fn();
  let hint = false;
  function Probe() {
    flow = useReminderFlow({ onSent });
    return h('div', null, flow.renderConfirm('I1', { countdownHint: hint }), flow.dialog);
  }

  beforeEach(() => {
    app.invoices = [{ id: 'I1', number: 'FAC-0144', client: 'C-01', amount: 1000, due: '2026-11-01', status: 'overdue' } as Invoice];
    app.payments = [{ id: 'P1', inv: 'I1', amount: 300, status: 'completed' } as Payment];
    m.notes.mockResolvedValue([{ invoiceId: 'I1', amount: 200 }]);
    m.activity.mockResolvedValue(undefined);
    act(() => { root.render(h(Probe)); });
  });

  it('opens the reminder with what is left to pay, then shows the line once sent by email', async () => {
    await act(async () => { flow.open('I1'); });
    expect(flow.isOpen).toBe(true);
    const textarea = host.querySelector('textarea')!;
    expect(textarea.value).toContain('FAC-0144');
    expect(textarea.value).toContain(`${(500).toLocaleString('fr-FR')} F CFA`);
    const email = [...host.querySelectorAll('a')].find(a => a.href.startsWith('mailto:'))!;
    host.addEventListener('click', e => e.preventDefault()); // jsdom can't open the email app
    act(() => { email.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(flow.isOpen).toBe(false);
    expect(flow.confirmation('I1')).toMatchObject({ text: 'Relance préparée pour Kossi BTP', sub: 'par email · FAC-0144' });
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(m.activity).toHaveBeenCalledWith('org-1', expect.objectContaining({ kind: 'sent' }));
    expect(host.textContent).toContain('Fermer');
    act(() => { vi.advanceTimersByTime(8000); });
    expect(flow.confirmation('I1')).toBeUndefined();
  });

  it('says how long the line stays when asked (dashboard « Ça vous attend »)', async () => {
    hint = true;
    act(() => { root.render(h(Probe)); });
    await act(async () => { flow.open('I1'); });
    const wa = [...host.querySelectorAll('a')].find(a => a.href.includes('wa.me') || a.href.includes('whatsapp'))
      ?? [...host.querySelectorAll('a')].find(a => a.href.startsWith('mailto:'))!;
    host.addEventListener('click', e => e.preventDefault());
    act(() => { wa.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    expect(host.querySelector('.confirm-sub')!.textContent).toMatch(/ · FAC-0144 · la ligne disparaît dans 8 s$/);
    hint = false;
  });

  it('does not open while the payment methods load', async () => {
    m.methods = { ...m.methods, status: 'loading' };
    act(() => { root.render(h(Probe)); });
    await act(async () => { flow.open('I1'); });
    expect(flow.isOpen).toBe(false);
    expect(app.showToast).toHaveBeenCalledWith(expect.any(String), true);
    m.methods = { ...m.methods, status: 'ready' };
  });

  it('says so when the amounts cannot be read', async () => {
    m.notes.mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => { flow.open('I1'); });
    expect(flow.isOpen).toBe(false);
    expect(app.showToast).toHaveBeenCalledWith('La relance n\'a pas pu être préparée. Réessayez.', true);
  });
});
