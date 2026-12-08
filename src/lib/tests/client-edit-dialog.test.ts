// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ClientEditDialog from '@/components/contacts/ClientEditDialog';
import { clientForm } from '@/lib/client-edit';
import type { ClientRecord } from '@/lib/schemas';

// « Modifier le client » opens a centred dialog (no more slide-in drawer, no figures in it).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KB: ClientRecord = {
  code: 'KB', av: 'av-a', name: 'KOSSI BTP', contact: 'Awa Kossi', email: 'awa@kossi.bf', phone: '—', city: 'Ouagadougou',
  invoices: 0, billed: 0, balance: 780_000, status: 'active', clientType: 'PM',
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('ClientEditDialog', () => {
  it('edits the record in a modal dialog, without the old figures', async () => {
    const onSave = vi.fn(async () => true);
    const onClose = vi.fn();
    act(() => { root.render(h(ClientEditDialog, { name: KB.name, initial: clientForm(KB), onSave, onClose })); });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.closest('.inv-overlay')).not.toBeNull();
    expect(host.querySelector('.new-inv-panel, .stat-box')).toBeNull();
    expect(host.textContent).not.toMatch(/Total facturé|Solde impayé/);
    expect(dialog.querySelector('.inv-modal-title')!.textContent).toBe('Modifier KOSSI BTP');
    const name = dialog.querySelector<HTMLInputElement>('input.form-input')!;
    expect(name.value).toBe('KOSSI BTP');
    type(name, 'KOSSI BTP SA');
    await act(async () => { dialog.querySelector<HTMLFormElement>('form')!.requestSubmit(); });
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'KOSSI BTP SA', phone: '', email: 'awa@kossi.bf' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('stays open when the save fails', async () => {
    const onClose = vi.fn();
    act(() => { root.render(h(ClientEditDialog, { name: KB.name, initial: clientForm(KB), onSave: async () => false, onClose })); });
    await act(async () => { host.querySelector<HTMLFormElement>('form')!.requestSubmit(); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { host.querySelector<HTMLButtonElement>('.inv-modal-foot .btn:not(.btn-primary)')!.click(); });
    expect(onClose).toHaveBeenCalled();
  });
});
