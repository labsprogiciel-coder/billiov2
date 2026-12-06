// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The « Dossier KYB » of a client record: the information read on the pieces, grouped, not the files.

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/api/worker-auth', () => ({ authHeaders: async () => ({}) }));

import KybSection, { type KybPermissions } from '@/components/contacts/KybSection';
import type { ClientDocument, KybFieldMetas, KybValues } from '@/lib/kyb';
import type { ClientDocumentsApi } from '@/lib/use-client-documents';
import { KYB_GROUPS_STORAGE_KEY, readingUnderWay } from '@/lib/kyb-panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function kybDoc(docType: string, values: KybValues, over: Partial<ClientDocument> = {}): ClientDocument {
  const fields: KybFieldMetas = {};
  for (const k of Object.keys(values) as (keyof KybValues)[]) fields[k] = { source: 'ocr', confidence: 0.95, p_null: 0.01 };
  return {
    id: `id-${docType}`, clientCode: 'KB', docType, filePath: `org/KB/${docType}.pdf`, fileName: `${docType}-scan.pdf`,
    status: 'verified', readStatus: 'read', readValues: values, readFields: fields, ...over,
  };
}

const RCCM = kybDoc('rccm', { denomination: 'KOSSI BTP', forme_juridique: 'SARL', rccm_number: 'BF-OUA-2019-B-1234' });
const RIB = kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '0421' });
function ifuToCheck(): ClientDocument {
  const d = kybDoc('ifu', { ifu_number: '00012345B', regime: 'RSI' }, { status: 'pending', readStatus: 'to_check' });
  d.readFields.ifu_number = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
  return d;
}

const ALL: KybPermissions = { write: true, check: true, remove: true };
const NONE: KybPermissions = { write: false, check: false, remove: false };

function makeApi(): ClientDocumentsApi {
  return {
    docs: [], loading: false,
    upload: vi.fn(async () => true), setStatus: vi.fn(async () => true), setDates: vi.fn(async () => true),
    remove: vi.fn(async () => true), open: vi.fn(async () => {}), correct: vi.fn(async () => true), reread: vi.fn(async () => true),
    readingLive: d => readingUnderWay(d),
  };
}

let host: HTMLDivElement;
let root: Root;
let api: ClientDocumentsApi;

function render(docs: ClientDocument[], can: KybPermissions = ALL, client: { ifu?: string; rccm?: string } = {}, coffreUrl?: string) {
  act(() => {
    root.render(h(MemoryRouter, null, h(KybSection, {
      client: { code: 'KB', name: 'Kossi BTP', email: 'a@b.bf', ...client },
      type: 'PM', docs, api, can, orgName: 'Billio', coffreUrl,
    })));
  });
}

const groupEl = (title: string) => Array.from(host.querySelectorAll<HTMLElement>('.kyb-group'))
  .find(g => g.querySelector('.kyb-group-toggle')?.textContent === title);
const toggleOf = (title: string) => groupEl(title)!.querySelector<HTMLButtonElement>('.kyb-group-toggle')!;
const buttons = () => Array.from(host.querySelectorAll('button')).map(b => b.textContent ?? '');
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  api = makeApi();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('KybSection', () => {
  it('shows the groups read, not the files', () => {
    render([RCCM, ifuToCheck(), RIB]);
    expect(Array.from(host.querySelectorAll('.kyb-group-toggle')).map(b => b.textContent)).toEqual(['Entreprise', 'Fiscal et social', 'Banque']);
    expect(host.textContent).not.toContain('scan.pdf');
    expect(buttons()).not.toContain('Voir');
    expect(buttons()).not.toContain('Remplacer');
    // The AI pill once, on the first group
    expect(host.querySelectorAll('.vault-ai-pill')).toHaveLength(1);
    expect(groupEl('Entreprise')!.querySelector('.vault-ai-pill')).not.toBeNull();
    expect(buttons().some(b => b.includes('Ajouter une pièce'))).toBe(true);
  });

  it('opens by default only the groups with something to check, and remembers a choice', () => {
    render([RCCM, ifuToCheck(), RIB]);
    expect(toggleOf('Entreprise').getAttribute('aria-expanded')).toBe('false');
    expect(toggleOf('Fiscal et social').getAttribute('aria-expanded')).toBe('true');
    const ent = groupEl('Entreprise')!;
    expect(ent.querySelector('.kyb-group-summary')!.textContent).toBe('KOSSI BTP · SARL · RCCM BF-OUA-2019-B-1234');
    const body = document.getElementById(toggleOf('Entreprise').getAttribute('aria-controls')!)!;
    expect(body.hidden).toBe(true);

    click(toggleOf('Entreprise'));
    expect(toggleOf('Entreprise').getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
    expect(ent.querySelector('.kyb-group-summary')).toBeNull();
    expect(body.textContent).toContain('Dénomination');
    click(toggleOf('Fiscal et social'));
    expect(toggleOf('Fiscal et social').getAttribute('aria-expanded')).toBe('false');
    expect(JSON.parse(localStorage.getItem(KYB_GROUPS_STORAGE_KEY)!)).toEqual({ entreprise: true, fiscal: false });

    // Another record: the remembered choice wins over the default
    act(() => root.unmount());
    root = createRoot(host);
    render([RCCM, ifuToCheck()]);
    expect(toggleOf('Entreprise').getAttribute('aria-expanded')).toBe('true');
    expect(toggleOf('Fiscal et social').getAttribute('aria-expanded')).toBe('false');
  });

  it('confirms a value to check from its small editor', () => {
    const ifu = ifuToCheck();
    render([ifu]);
    const value = groupEl('Fiscal et social')!.querySelector<HTMLButtonElement>('button.kyb-value')!;
    expect(value.textContent).toBe('00012345B · à vérifier');
    click(value);
    expect(value.getAttribute('aria-expanded')).toBe('true');
    const pop = document.getElementById(value.getAttribute('aria-controls')!)!;
    expect(pop.getAttribute('role')).toBe('dialog');
    expect(pop.contains(document.activeElement)).toBe(true);
    const confirm = Array.from(pop.querySelectorAll('button')).find(b => b.textContent === 'Confirmer')!;
    click(confirm);
    expect(api.correct).toHaveBeenCalledWith(ifu, 'ifu_number', '00012345B');
  });

  it('opens the piece from the editor, and closes it on Escape', () => {
    const ifu = ifuToCheck();
    render([ifu]);
    const value = host.querySelector<HTMLButtonElement>('button.kyb-value')!;
    click(value);
    const pop = host.querySelector<HTMLElement>('.kyb-pop')!;
    click(Array.from(pop.querySelectorAll('button')).find(b => b.textContent === 'Voir la pièce')!);
    expect(api.open).toHaveBeenCalledWith(ifu);
    act(() => { pop.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('.kyb-pop')).toBeNull();
    expect(document.activeElement).toBe(value);
  });

  it('corrects a value', () => {
    const ifu = ifuToCheck();
    render([ifu]);
    click(host.querySelector('button.kyb-value')!);
    click(Array.from(host.querySelectorAll('.kyb-pop button')).find(b => b.textContent === 'Corriger')!);
    const input = host.querySelector<HTMLInputElement>('.kyb-pop input')!;
    expect(document.activeElement).toBe(input);
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, '00012346Y');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { host.querySelector('.kyb-pop form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(api.correct).toHaveBeenCalledWith(ifu, 'ifu_number', '00012346Y');
  });

  it('closes an open editor when the file is replaced, and never sends the draft for the new file', () => {
    const ifu = ifuToCheck();
    render([ifu]);
    click(host.querySelector('button.kyb-value')!);
    click(Array.from(host.querySelectorAll('.kyb-pop button')).find(b => b.textContent === 'Corriger')!);
    expect(host.querySelector('.kyb-pop')).not.toBeNull();
    const replaced = { ...ifuToCheck(), filePath: 'org/KB/ifu-new.pdf' };
    render([replaced]);
    expect(host.querySelector('.kyb-pop')).toBeNull();
    expect(api.correct).not.toHaveBeenCalled();
  });

  it('never shows more than the last 4 digits of the account', () => {
    render([kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '012345678901' })]);
    click(toggleOf('Banque'));
    const text = groupEl('Banque')!.textContent!;
    expect(text).toContain('•••• 8901');
    expect(text).not.toMatch(/\d{5,}/);
  });

  it('shows the Écart group only when the record differs', () => {
    const ifu = kybDoc('ifu', { ifu_number: '00012345B' });
    render([ifu], ALL, { ifu: '00012345B' });
    expect(groupEl('Écart avec la fiche')).toBeUndefined();
    render([ifu], ALL, { ifu: '00012346Y' });
    const g = groupEl('Écart avec la fiche')!;
    expect(toggleOf('Écart avec la fiche').getAttribute('aria-expanded')).toBe('true');
    expect(g.querySelector('.kyb-value.warn')!.textContent).toBe('00012346Y');
    expect(g.textContent).toContain('La fiche client indique un autre IFU.');
  });

  it('lists the missing pieces with the request and Coffre buttons', () => {
    render([RCCM, RIB], ALL, {}, '/accounting/coffre?client=KB');
    expect(host.querySelector('.kyb-missing')!.textContent).toBe('Manquantes : Attestation IFU, Statuts de la société, Attestation de situation fiscale, Attestation CNSS, CNIB du gérant');
    expect(buttons()).toContain('Demander les pièces (5)');
    const coffre = Array.from(host.querySelectorAll('a')).find(a => a.textContent === 'Voir dans le Coffre')!;
    expect(coffre.getAttribute('href')).toBe('/accounting/coffre?client=KB');
  });

  it('checks a piece from the group menu', () => {
    const ifu = ifuToCheck();
    render([ifu]);
    const verify = Array.from(groupEl('Fiscal et social')!.querySelectorAll('button')).find(b => b.textContent === 'Vérifier')!;
    expect(verify.getAttribute('aria-haspopup')).toBe('menu');
    click(verify);
    const menu = host.querySelector('[role="menu"]')!;
    expect(menu.contains(document.activeElement)).toBe(true);
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(b => b.textContent);
    expect(items).toEqual(['Voir la pièce', 'Marquer vérifiée', 'Refuser', 'Remplacer le fichier', 'Modifier les dates', 'Supprimer']);
    click(Array.from(menu.querySelectorAll('[role="menuitem"]')).find(b => b.textContent === 'Marquer vérifiée')!);
    expect(api.setStatus).toHaveBeenCalledWith(ifu, 'verified');
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('starts a failed reading again', () => {
    const failed = kybDoc('rccm', {}, { readStatus: 'failed' });
    render([failed]);
    const g = groupEl('Entreprise')!;
    expect(g.textContent).toContain('lecture échouée');
    click(Array.from(g.querySelectorAll('button')).find(b => b.textContent === 'Relancer')!);
    expect(api.reread).toHaveBeenCalledWith(failed);
  });

  it('offers to start a reading that never ran', () => {
    const old = kybDoc('rccm', {}, { readStatus: 'pending', uploadedAt: '2025-03-01T10:00:00Z' });
    render([old]);
    const g = groupEl('Entreprise')!;
    expect(g.textContent).toContain('pas encore lu');
    expect(g.textContent).not.toContain('lecture en cours');
    click(Array.from(g.querySelectorAll('button')).find(b => b.textContent === 'Relancer')!);
    expect(api.reread).toHaveBeenCalledWith(old);
  });

  it('gives the focus to the group once a value is confirmed', async () => {
    render([ifuToCheck()]);
    const value = groupEl('Fiscal et social')!.querySelector<HTMLButtonElement>('button.kyb-value')!;
    click(value);
    await act(async () => { Array.from(host.querySelectorAll<HTMLButtonElement>('.kyb-pop button')).find(b => b.textContent === 'Confirmer')!.click(); });
    expect(host.querySelector('.kyb-pop')).toBeNull();
    expect(document.activeElement).toBe(toggleOf('Fiscal et social'));
  });

  it('keeps the focus on the menu button after a menu action', async () => {
    render([ifuToCheck()]);
    const verify = Array.from(groupEl('Fiscal et social')!.querySelectorAll('button')).find(b => b.textContent === 'Vérifier')!;
    expect(verify.getAttribute('aria-label')).toBe('Vérifier les pièces : Fiscal et social');
    click(verify);
    await act(async () => { Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(b => b.textContent === 'Marquer vérifiée')!.click(); });
    expect(document.activeElement).toBe(verify);
  });

  it('says a closed group has something to check, and what the closed section holds', () => {
    localStorage.setItem(KYB_GROUPS_STORAGE_KEY, JSON.stringify({ fiscal: false }));
    render([RCCM, ifuToCheck(), RIB]);
    const summary = groupEl('Fiscal et social')!.querySelector('.kyb-group-summary')!;
    expect(summary.querySelector('.kyb-group-flag')!.textContent).toBe('À vérifier · ');
    expect(groupEl('Entreprise')!.querySelector('.kyb-group-flag')).toBeNull();
    // The whole section closed: its state stays visible
    expect(host.querySelector('.kyb-state')).toBeNull();
    click(host.querySelector('.cr-toggle')!);
    expect(host.querySelector('.kyb-state')!.textContent).toBe('2 sur 7 vérifiés · 1 à vérifier · 4 manquants');
  });

  it('opens by itself on a difference with the record or a value to check, even when every piece is checked', () => {
    const show = (docs: ClientDocument[], client: { ifu?: string } = {}) => act(() => {
      root.render(h(MemoryRouter, null, h(KybSection, {
        client: { code: 'KB', name: 'Kossi BTP', ...client }, type: 'PC', docs, api, can: ALL, orgName: 'Billio',
      })));
    });
    const all = [
      kybDoc('rccm', { denomination: 'KOSSI BTP' }), kybDoc('ifu', { ifu_number: '00012345B' }),
      kybDoc('asf', {}, { expiresOn: '2099-01-01' }), kybDoc('cnib', { full_name: 'KOSSI Ibrahim' }),
    ];
    const state = () => { click(host.querySelector('.cr-toggle')!); const t = host.querySelector('.kyb-state')!; return [t.textContent, t.className]; };
    show(all, { ifu: '00012345B' });
    expect(host.querySelector('.cr-toggle')!.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.kyb-state')!.textContent).toBe('Dossier complet');

    act(() => root.unmount()); root = createRoot(host);
    show(all, { ifu: '00012346Y' });
    expect(host.querySelector('.cr-toggle')!.getAttribute('aria-expanded')).toBe('true');
    expect(state()).toEqual(['Dossier complet · écart avec la fiche', 'kyb-state attention']);

    act(() => root.unmount()); root = createRoot(host);
    const doubt = kybDoc('ifu', { ifu_number: '00012345B' }, { readStatus: 'to_check' });
    doubt.readFields.ifu_number = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    show([...all.filter(d => d.docType !== 'ifu'), doubt]);
    expect(host.querySelector('.cr-toggle')!.getAttribute('aria-expanded')).toBe('true');
    expect(state()).toEqual(['Dossier complet · informations à vérifier', 'kyb-state attention']);
  });

  it('never sends a pasted account number, only 4 digits', () => {
    const rib = kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '0421' }, { readStatus: 'to_check' });
    rib.readFields.account_last4 = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    render([rib]);
    click(host.querySelector('button.kyb-value')!);
    click(Array.from(host.querySelectorAll('.kyb-pop button')).find(b => b.textContent === 'Corriger')!);
    const input = host.querySelector<HTMLInputElement>('.kyb-pop input')!;
    const type = (v: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = () => act(() => { host.querySelector('.kyb-pop form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(input.maxLength).toBe(-1);
    type('012345678901');
    submit();
    expect(api.correct).not.toHaveBeenCalled();
    expect(host.querySelector('.kyb-pop [role="alert"]')!.textContent).toBe('Indiquez seulement les 4 derniers chiffres du compte.');
    type('8901');
    submit();
    expect(api.correct).toHaveBeenCalledWith(rib, 'account_last4', '8901');
  });

  it('never sends a bank name carrying an account number', () => {
    const rib = kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '0421' }, { readStatus: 'to_check' });
    rib.readFields.bank_name = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    render([rib]);
    click(host.querySelector('button.kyb-value')!);
    click(Array.from(host.querySelectorAll('.kyb-pop button')).find(b => b.textContent === 'Corriger')!);
    const input = host.querySelector<HTMLInputElement>('.kyb-pop input')!;
    const type = (v: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = () => act(() => { host.querySelector('.kyb-pop form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    type('Coris Bank 0123 4567 8901');
    submit();
    expect(api.correct).not.toHaveBeenCalled();
    expect(host.querySelector('.kyb-pop [role="alert"]')!.textContent).toBe('Indiquez seulement le nom de la banque, sans numéro de compte.');
    type('Coris Bank');
    submit();
    expect(api.correct).toHaveBeenCalledWith(rib, 'bank_name', 'Coris Bank');
  });

  it('gives an observer no write action', () => {
    render([RCCM, ifuToCheck(), kybDoc('rib', {}, { readStatus: 'failed' })], NONE, {}, undefined);
    const all = buttons();
    expect(all.some(b => b.includes('Ajouter une pièce'))).toBe(false);
    expect(all.some(b => b.includes('Demander les pièces'))).toBe(false);
    expect(all).not.toContain('Relancer');
    expect(all).not.toContain('Vérifier');
    click(host.querySelector('button.kyb-value')!);
    const pop = Array.from(host.querySelectorAll('.kyb-pop button')).map(b => b.textContent);
    expect(pop).toEqual(['Voir la pièce']);
    // The pieces menu only lets them see the files
    click(groupEl('Banque')!.querySelector('.kyb-more')!);
    expect(Array.from(host.querySelectorAll('[role="menuitem"]')).map(b => b.textContent)).toEqual(['Voir la pièce']);
  });

  it('keeps the message of a client asked for nothing', () => {
    act(() => {
      root.render(h(MemoryRouter, null, h(KybSection, {
        client: { code: 'CC1', name: 'Comptant' }, type: 'CC', docs: [], api, can: ALL, orgName: 'Billio',
      })));
    });
    expect(host.textContent).toContain('Aucun document demandé');
  });
});
