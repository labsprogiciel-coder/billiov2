// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaymentDialog, { type PaymentDialogInvoice } from '@/components/PaymentDialog';
import { fmt } from '@/data';
import { todayISO } from '@/lib/invoice-status';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const invoice: PaymentDialogInvoice = {
  id: 'inv-1', ref: 'FAC-2026-0042', clientName: 'Sonabel', balance: 118_000, due: '2020-01-01',
  withholding: { chargesVat: true, vatAmount: 18_000, netHT: 100_000, scenario: 'resident-with-ifu' },
};

type Props = Parameters<typeof PaymentDialog>[0];
const render = (props: Partial<Props>) => act(() => root.render(h(PaymentDialog, {
  onSubmit: () => Promise.resolve(), onClose: () => {}, ...props,
})));
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const byLabel = <T extends HTMLElement = HTMLInputElement>(text: string): T => {
  const label = Array.from(document.querySelectorAll('label')).find(l => l.textContent?.startsWith(text))!;
  return document.getElementById(label.htmlFor) as T;
};
function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); });
}
const submit = async () => {
  await act(async () => { $('button[type="submit"]').click(); });
};

describe('PaymentDialog', () => {
  it('is a labelled modal dialog titled with the invoice number', () => {
    render({ invoice });
    const dialog = $('[role="dialog"]');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Encaisser FAC-2026-0042');
    const sub = $('.pay-dialog-sub').textContent!;
    expect(sub).toContain('Sonabel · reste dû');
    expect(sub).toContain(`${fmt(118_000)} F CFA`);
    expect(sub).toMatch(/en retard de \d+ j/);
  });

  it('says the lateness the row said, even before the due date', () => {
    render({ invoice: { ...invoice, due: '2999-01-01', daysLate: 3 } });
    expect($('.pay-dialog-sub').textContent).toContain('en retard de 3 j');
  });

  it('reads the « Retenues » of an invoice opened without them', async () => {
    const load = vi.fn(() => Promise.resolve(invoice.withholding));
    const bare = { ...invoice, withholding: undefined };
    render({ invoice: bare, loadWithholding: load });
    await act(async () => {});
    expect(load).toHaveBeenCalledWith('inv-1');
    expect($('.pay-dialog-disclosure').textContent).toContain('Retenues');
  });

  it('shows no « Retenues » when they cannot be read', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render({ invoice: { ...invoice, withholding: undefined }, loadWithholding: () => Promise.reject(new Error('x')) });
    await act(async () => {});
    expect(document.querySelector('.pay-dialog-disclosure')).toBeNull();
    err.mockRestore();
  });

  it('says nothing about lateness before the due date', () => {
    render({ invoice: { ...invoice, due: '2999-01-01' } });
    expect($('.pay-dialog-sub').textContent).not.toContain('retard');
  });

  it('opens on the balance, cash, today, with the amount focused', () => {
    render({ invoice });
    const amount = byLabel('Montant reçu');
    expect(amount.value).toBe('118\u00a0000'); // grouped, as on the board
    expect(document.activeElement).toBe(amount);
    expect(byLabel<HTMLSelectElement>('Moyen de paiement').value).toBe('cash');
    expect(byLabel('Date').value).toBe(todayISO());
  });

  it('changes the reference placeholder with the method', () => {
    render({ invoice });
    type(byLabel<HTMLSelectElement>('Moyen de paiement'), 'momo');
    expect(byLabel('Référence').placeholder).toBe('Réf MTN / Orange');
  });

  it('keeps the withholdings folded until asked', () => {
    render({ invoice });
    const toggle = $('.pay-dialog-disclosure');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect($('.pay-dialog-withhold-body').hidden).toBe(true);
    act(() => toggle.click());
    expect($('.pay-dialog-withhold-body').hidden).toBe(false);
    const apply = Array.from(document.querySelectorAll<HTMLButtonElement>('.pay-dialog-apply')).find(b => b.textContent === 'Appliquer 30 %')!;
    act(() => apply.click());
    expect(byLabel('Retenue TVA').value).toBe('5400');
  });

  it('submits the values', async () => {
    const onSubmit = vi.fn(() => Promise.resolve());
    render({ invoice, onSubmit });
    type(byLabel('Montant reçu'), '50000');
    type(byLabel('Référence'), ' R-1 ');
    await submit();
    expect(onSubmit).toHaveBeenCalledWith({
      invoiceId: 'inv-1', method: 'cash', amount: 50_000, ref: 'R-1', date: todayISO(), tvaRetenue: 0, serviceWithholding: 0,
    });
  });

  it('shows a validation error inline and does not submit', async () => {
    const onSubmit = vi.fn(() => Promise.resolve());
    render({ invoice, onSubmit });
    type(byLabel('Montant reçu'), '200000');
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect($('[role="alert"]').textContent).toBe(`Saisissez un montant entre 1 et ${fmt(118_000)} F CFA.`);
  });

  it('shows a failed save inline and stays open', async () => {
    const onClose = vi.fn();
    render({ invoice, onClose, onSubmit: () => Promise.reject(new Error('Réseau indisponible')) });
    await submit();
    expect($('[role="alert"]').textContent).toBe('Réseau indisponible');
    expect(onClose).not.toHaveBeenCalled();
    expect($<HTMLButtonElement>('button[type="submit"]').disabled).toBe(false);
  });

  it('is busy while saving', async () => {
    let resolve!: () => void;
    render({ invoice, onSubmit: () => new Promise<void>(r => { resolve = r; }) });
    await submit();
    const btn = $<HTMLButtonElement>('button[type="submit"]');
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain('Enregistrement…');
    await act(async () => { resolve(); });
    expect(btn.disabled).toBe(false);
  });

  it('closes on Escape and on « Annuler »', () => {
    const onClose = vi.fn();
    render({ invoice, onClose });
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    const cancel = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Annuler')!;
    act(() => cancel.click());
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  describe('picker mode', () => {
    const other: PaymentDialogInvoice = { id: 'inv-2', ref: 'FAC-2026-0043', clientName: 'Onea', balance: 25_000 };

    it('asks for the invoice first, then fills its balance', async () => {
      const onSubmit = vi.fn(() => Promise.resolve());
      render({ invoices: [invoice, other], onSubmit });
      const pick = byLabel<HTMLSelectElement>('Facture');
      expect(document.activeElement).toBe(pick);
      expect($('#' + CSS.escape($('[role="dialog"]').getAttribute('aria-labelledby')!)).textContent).toBe('Encaisser une facture');
      await submit();
      expect($('[role="alert"]').textContent).toBe('Choisissez la facture à encaisser.');
      type(pick, 'inv-2');
      expect(byLabel('Montant reçu').value).toBe('25\u00a0000');
      expect($('.inv-modal-title').textContent).toBe('Encaisser FAC-2026-0043');
      expect(document.querySelector('.pay-dialog-disclosure')).toBeNull();
      await submit();
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: 'inv-2', amount: 25_000 }));
    });

    it('reads the « Retenues » of the picked invoice', async () => {
      const load = vi.fn(() => Promise.resolve({ chargesVat: true, vatAmount: 4_500, netHT: 25_000 }));
      render({ invoices: [other], loadWithholding: load });
      await act(async () => {});
      expect(load).not.toHaveBeenCalled();
      type(byLabel<HTMLSelectElement>('Facture'), 'inv-2');
      await act(async () => {});
      expect(load).toHaveBeenCalledWith('inv-2');
      expect($('.pay-dialog-disclosure').textContent).toContain('Retenues');
    });
  });
});
