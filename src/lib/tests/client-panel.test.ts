// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The client record without repetition: one line per fact with its proof (ClientIdentity), the KYB pieces as a
// status line (KybPieces), and the Coffre's documents without the KYB pieces (ClientVaultSection).

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/api/worker-auth', () => ({ authHeaders: async () => ({}) }));

import ClientIdentity, { PERSON_FOLD_STORAGE_KEY } from '@/components/contacts/ClientIdentity';
import KybPieces, { type KybPermissions } from '@/components/contacts/KybPieces';
import ClientVaultSection from '@/components/contacts/ClientVaultSection';
import { clientFacts, kybListedIds, type ClientFactsRecord } from '@/lib/client-facts';
import { kybToVault, type VaultDocument } from '@/lib/vault';
import type { ClientDocument, KybFieldMetas, KybValues } from '@/lib/kyb';
import type { ClientDocumentsApi } from '@/lib/use-client-documents';
import { readingUnderWay } from '@/lib/kyb-panel';
import { todayISO } from '@/lib/invoice-status';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function kybDoc(docType: string, values: KybValues, over: Partial<ClientDocument> = {}): ClientDocument {
  const fields: KybFieldMetas = {};
  for (const k of Object.keys(values) as (keyof KybValues)[]) fields[k] = { source: 'ocr', confidence: 0.95, p_null: 0.01 };
  return {
    id: `id-${docType}`, clientCode: 'KB', docType, filePath: `org/KB/${docType}.pdf`, fileName: `${docType}-scan.pdf`,
    status: 'verified', readStatus: 'read', readValues: values, readFields: fields, ...over,
  };
}

const RECORD: ClientFactsRecord = {
  name: 'KOSSI BTP', ifu: '', rccm: 'BF-OUA-2015-B-1201', taxRegime: 'RSI', fiscalDivision: '',
  city: 'Ouagadougou', country: 'Burkina Faso', contact: 'Awa Kossi', email: 'awa@kossi.bf', phone: '70 00 00 00',
};
const RCCM = kybDoc('rccm', { denomination: 'KOSSI BTP', forme_juridique: 'SARL', rccm_number: 'BF-OUA-2019-B-1234', siege: 'Ouagadougou, secteur 15' });
const IFU = kybDoc('ifu', { ifu_number: '00012345B', regime: 'RSI' });
function ifuToCheck(): ClientDocument {
  const d = kybDoc('ifu', { ifu_number: '00012345B', regime: 'RSI' }, { status: 'pending', readStatus: 'to_check' });
  d.readFields.ifu_number = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
  return d;
}
const PERSON = [
  kybDoc('cnib-gerant', { full_name: 'KOSSI Ibrahim', expires_on: '2030-09-30' }, { expiresOn: '2030-09-30' }),
  kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '0421' }),
];

const ALL: KybPermissions = { write: true, check: true, remove: true };
const NONE: KybPermissions = { write: false, check: false, remove: false };

function makeApi(): ClientDocumentsApi {
  return {
    docs: [], loading: false,
    upload: vi.fn(async () => true), setStatus: vi.fn(async () => true), setDates: vi.fn(async () => true),
    remove: vi.fn(async () => true), open: vi.fn(async () => {}), correct: vi.fn(async () => true), reread: vi.fn(async () => true),
    keep: vi.fn(async () => true), readingLive: d => readingUnderWay(d),
  };
}

let host: HTMLDivElement;
let root: Root;
let api: ClientDocumentsApi;
let onTake: ReturnType<typeof vi.fn<(patch: object) => Promise<boolean>>>;

function identity(docs: ClientDocument[], writable = true, record: Partial<ClientFactsRecord> = {}) {
  const facts = clientFacts({ ...RECORD, ...record }, 'PM', docs, todayISO());
  act(() => { root.render(h(ClientIdentity, { facts, api, writable, onTake })); });
}

function pieces(docs: ClientDocument[], can: KybPermissions = ALL, type: 'PM' | 'CC' = 'PM', coffreUrl?: string) {
  act(() => {
    root.render(h(MemoryRouter, null, h(KybPieces, {
      client: { code: 'KB', name: 'Kossi BTP', email: 'a@b.bf' }, type, docs, api, can, orgName: 'Billio', coffreUrl,
    })));
  });
}

const buttons = (el: ParentNode = host) => Array.from(el.querySelectorAll('button')).map(b => b.textContent ?? '');
const button = (text: string, el: ParentNode = host) => Array.from(el.querySelectorAll('button')).find(b => b.textContent === text);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const line = (label: string) => Array.from(host.querySelectorAll<HTMLElement>('.cf-row')).find(r => r.querySelector('dt')?.textContent === label);
const section = (title: string) => Array.from(host.querySelectorAll<HTMLElement>('section')).find(s => s.querySelector('h3')?.textContent?.includes(title));

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  api = makeApi();
  onTake = vi.fn(async () => true);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('ClientIdentity', () => {
  it('shows each fact once, with its proof', () => {
    identity([RCCM, IFU]);
    expect(Array.from(host.querySelectorAll('h3')).map(t => t.textContent)).toEqual(['Identité', 'Fiscal et social', 'Contact']);
    expect(line('Dénomination')!.querySelector('.cf-chip.match')!.textContent).toBe('✓ RCCM');
    expect(line('Dénomination')!.querySelector('.cf-chip')!.getAttribute('title')).toBe('Conforme à l’extrait RCCM');
    expect(line('Forme juridique')!.querySelector('.cf-chip.read')!.textContent).toBe('✦ lu');
    expect(line('Régime')!.querySelector('.cf-chip.match')!.textContent).toBe('✓ IFU');
    // The head office says more than the city: no « Ville » line
    expect(line('Ville')).toBeUndefined();
    expect(line('Siège')!.textContent).toContain('Ouagadougou, secteur 15');
    // No separate « Écart » group any more
    expect(host.textContent).not.toContain('Écart');
  });

  it('lets an editor take a value read into the record, one field at a time', async () => {
    identity([RCCM, IFU]);
    // Record empty (IFU): the value read, never filled by itself
    const ifu = line('IFU')!;
    expect(ifu.querySelector('.cf-value')!.textContent).toBe('00012345B');
    expect(ifu.querySelector('.cf-chip.read')).not.toBeNull();
    expect(onTake).not.toHaveBeenCalled();
    await act(async () => { button('Reprendre dans la fiche', ifu)!.click(); });
    expect(onTake).toHaveBeenCalledWith({ ifu: '00012345B' });

    // A difference: the record, then what the piece says, on the same line
    const rccm = line('RCCM')!;
    expect(rccm.classList.contains('mismatch')).toBe(true);
    expect(rccm.querySelector('.cf-value')!.textContent).toBe('BF-OUA-2015-B-1201');
    // The box shows the record and its actions only: what the piece says is on hover and for screen readers
    const diff = rccm.querySelector('.cf-diff')!;
    expect(Array.from(diff.childNodes).filter(n => !(n as Element).classList?.contains('sr-only')).map(n => n.textContent).join(''))
      .toBe('Reprendre la pièceGarder la ficheVoir la pièce');
    expect(diff.querySelector('.sr-only')!.textContent).toBe('L’extrait RCCM indique BF-OUA-2019-B-1234.');
    expect(rccm.getAttribute('title')).toBe('L’extrait RCCM indique BF-OUA-2019-B-1234.');
    expect(buttons(rccm)).toEqual(['Reprendre la pièce', 'Garder la fiche', 'Voir la pièce']);
    await act(async () => { button('Reprendre la pièce', rccm)!.click(); });
    expect(onTake).toHaveBeenLastCalledWith({ rccm: 'BF-OUA-2019-B-1234' });
    click(button('Voir la pièce', rccm)!);
    expect(api.open).toHaveBeenCalledWith(RCCM);
  });

  it('gives an observer the differences and the pieces, but nothing to change', () => {
    identity([RCCM, IFU, ...PERSON], false);
    expect(buttons().filter(b => /Reprendre|Garder/.test(b))).toEqual([]);
    expect(buttons(line('RCCM')!)).toEqual(['Voir la pièce']);
    expect(line('IFU')!.querySelector('.cf-chip.read')).not.toBeNull();
  });

  it('keeps the record for the whole team', async () => {
    identity([RCCM]);
    await act(async () => { button('Garder la fiche', line('RCCM')!)!.click(); });
    expect(api.keep).toHaveBeenCalledWith(RCCM, 'rccm_number', 'BF-OUA-2015-B-1201');
    // The button goes with the difference: focus stays on the line, not on the page
    await act(async () => { await new Promise(r => requestAnimationFrame(r)); });
    expect(document.activeElement).toBe(line('RCCM')!.querySelector('dt'));
    // Once kept, the difference no longer shows while the record holds that value
    const kept = { ...RCCM, readFields: { ...RCCM.readFields, rccm_number: { ...RCCM.readFields.rccm_number!, kept: { value: 'BF-OUA-2015-B-1201', by_name: 'Awa', at: '2026-12-05T10:00:00Z' } } } };
    identity([kept]);
    const rccm = line('RCCM')!;
    expect(rccm.classList.contains('mismatch')).toBe(false);
    expect(rccm.querySelector('.cf-chip.kept')!.getAttribute('title')).toBe('L’extrait RCCM indique BF-OUA-2019-B-1234. Fiche gardée par Awa le 05/12/2026.');
    // Not only on hover: said to a screen reader too
    expect(Array.from(rccm.querySelectorAll('.sr-only')).map(e => e.textContent))
      .toContain('Fiche gardée : L’extrait RCCM indique BF-OUA-2019-B-1234. Fiche gardée par Awa le 05/12/2026.');
  });

  it('compares a doubtful value from its « à vérifier » chip, without a ✓ or a difference', () => {
    const doubt = ifuToCheck();
    identity([doubt], true, { ifu: '00012345A' });
    const ifu = line('IFU')!;
    expect(ifu.classList.contains('mismatch')).toBe(false);
    expect(ifu.querySelector('.cf-chip.match, .cf-chip.read')).toBeNull();
    // The record's value, then the chip; no line under it any more
    expect(ifu.querySelector('.cf-value')!.textContent).toBe('00012345A');
    expect(ifu.querySelectorAll('dd')).toHaveLength(1);
    expect(ifu.textContent).not.toContain('Lu sur');
    const chip = ifu.querySelector<HTMLButtonElement>('button.cf-chip.doubt')!;
    expect(chip.textContent).toBe('à vérifier');
    expect(chip.getAttribute('aria-label')).toBe('Vérifier IFU : 00012345B');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const pop = document.getElementById(chip.getAttribute('aria-controls')!)!;
    expect(pop.getAttribute('role')).toBe('dialog');
    expect(buttons(pop)).toEqual(['Voir la pièce', 'Confirmer', 'Corriger']);
    click(button('Confirmer', pop)!);
    expect(api.correct).toHaveBeenCalledWith(doubt, 'ifu_number', '00012345B');
  });

  it('gives each doubt of a line its own editor: a draft never moves to the other value', () => {
    const asf = kybDoc('asf', { issued_on: '2026-10-01', valid_until: '2027-01-31' }, { status: 'pending', readStatus: 'to_check' });
    asf.readFields.issued_on = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    asf.readFields.valid_until = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    identity([asf]);
    const [issued, until] = Array.from(line('Situation fiscale')!.querySelectorAll<HTMLButtonElement>('button.cf-chip.doubt'));
    click(issued!);
    click(button('Corriger', host.querySelector('.kyb-pop')!)!);
    const input = host.querySelector<HTMLInputElement>('.kyb-pop input')!;
    expect(input.value).toBe('2026-10-01');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2026-10-02');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The other date of the line: its editor starts afresh, on its own value
    click(until!);
    const pop = host.querySelector<HTMLElement>('.kyb-pop')!;
    expect(pop.querySelector('input')).toBeNull();
    expect(buttons(pop)).toEqual(['Voir la pièce', 'Confirmer', 'Corriger']);
    click(button('Corriger', pop)!);
    expect(host.querySelector<HTMLInputElement>('.kyb-pop input')!.value).toBe('2027-01-31');
    act(() => { host.querySelector<HTMLFormElement>('.kyb-pop form')!.requestSubmit(); });
    expect(api.correct).toHaveBeenCalledTimes(1);
    expect(api.correct).toHaveBeenCalledWith(asf, 'valid_until', '2027-01-31');
  });

  it('keeps the other doubt open when a save of the first one ends after it was opened', async () => {
    const asf = kybDoc('asf', { issued_on: '2026-10-01', valid_until: '2027-01-31' }, { status: 'pending', readStatus: 'to_check' });
    asf.readFields.issued_on = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    asf.readFields.valid_until = { source: 'ocr', confidence: 0.3, p_null: 0.01 };
    let finish!: (ok: boolean) => void;
    api.correct = vi.fn(() => new Promise<boolean>(r => { finish = r; }));
    identity([asf]);
    const [issued, until] = Array.from(line('Situation fiscale')!.querySelectorAll<HTMLButtonElement>('button.cf-chip.doubt'));
    click(issued!);
    click(button('Confirmer', host.querySelector('.kyb-pop')!)!);
    expect(api.correct).toHaveBeenCalledWith(asf, 'issued_on', '2026-10-01');
    // While the save is in flight, the user opens the line's other date
    click(until!);
    expect(until!.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { finish(true); });
    expect(until!.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.kyb-pop')).not.toBeNull();
    expect(buttons(host.querySelector('.kyb-pop')!)).toEqual(['Voir la pièce', 'Confirmer', 'Corriger']);
  });

  it('shows the value read with its chip when the record is empty', () => {
    identity([ifuToCheck()]);
    const ifu = line('IFU')!;
    expect(ifu.querySelector('.cf-main')!.textContent).toBe('00012345Bà vérifier');
    expect(ifu.querySelector('.cf-value.warn')!.textContent).toBe('00012345B');
    expect(button('Reprendre dans la fiche', ifu)).toBeUndefined();
  });

  it('opens the editor from the keyboard, closes it on Escape and gives the focus back to the chip', () => {
    identity([ifuToCheck()]);
    const chip = line('IFU')!.querySelector<HTMLButtonElement>('button.cf-chip.doubt')!;
    act(() => { chip.focus(); });
    // A native button: Enter and Space click it
    act(() => { chip.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); });
    const first = host.querySelector<HTMLElement>('.kyb-pop button')!;
    expect(document.activeElement).toBe(first);
    act(() => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('.kyb-pop')).toBeNull();
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(chip);
  });

  it('shows « Division fiscale » above « Service des impôts », with ✓ IFU for another office of the same group', () => {
    const ifu = kybDoc('ifu', { division_fiscale: 'DCI de Ouagadougou III' });
    identity([ifu], true, { fiscalDivision: 'DCI Ouaga 1' });
    const labels = Array.from(section('Fiscal et social')!.querySelectorAll('dt')).map(d => d.textContent);
    expect(labels.indexOf('Division fiscale')).toBe(labels.indexOf('Service des impôts') - 1);
    const group = line('Division fiscale')!;
    expect(group.querySelector('.cf-value')!.textContent).toBe('DCI');
    expect(group.querySelector('.cf-chip.match')!.textContent).toBe('✓ IFU');
    expect(group.classList.contains('mismatch')).toBe(false);
    expect(line('Service des impôts')!.classList.contains('mismatch')).toBe(true);
  });

  it('folds « Gérant · Banque » to one line, and remembers it open', () => {
    identity([RCCM, ...PERSON]);
    const toggle = () => section('Gérant · Banque')!.querySelector<HTMLButtonElement>('.cr-toggle')!;
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.cf-summary')!.textContent).toBe('KOSSI Ibrahim · CNIB valide · Coris Bank •••• 0421');
    expect(line('Compte')!.closest('[hidden]')).not.toBeNull();
    click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.cf-summary')).toBeNull();
    expect(line('Compte')!.closest('[hidden]')).toBeNull();
    expect(localStorage.getItem(PERSON_FOLD_STORAGE_KEY)).toBe('open');

    act(() => root.unmount());
    root = createRoot(host);
    identity([RCCM, ...PERSON]);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    click(toggle());
    expect(localStorage.getItem(PERSON_FOLD_STORAGE_KEY)).toBe('closed');
  });

  it('opens « Gérant · Banque » by itself on a doubt, and survives a blocked storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const rib = kybDoc('rib', { bank_name: 'Coris Bank', account_last4: '0421' }, { readStatus: 'to_check' });
    rib.readFields.bank_name = { source: 'ocr', confidence: 0.3 };
    identity([rib]);
    const toggle = section('Gérant · Banque')!.querySelector<HTMLButtonElement>('.cr-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(line('Banque')!.querySelector('button.cf-chip.doubt')!.getAttribute('aria-label')).toBe('Vérifier Banque : Coris Bank');
    click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.cf-flag')!.textContent).toBe('À vérifier · ');
  });
});

describe('KybPieces', () => {
  it('sums up the pieces on one line', () => {
    pieces([RCCM, ifuToCheck(), ...PERSON]);
    expect(host.querySelector('h3')!.textContent).toBe('Pièces KYB');
    expect(host.querySelector('.kyb-status')!.textContent)
      .toBe('4 sur 7 · 1 à vérifier · Manquantes : Statuts de la société, Attestation de situation fiscale, Attestation CNSS');
    expect(buttons()).toEqual(['Ajouter', 'Vérifier (1)', 'Demander (3)', 'Voir les 4 pièces']);
    // The values read are not repeated here
    expect(host.textContent).not.toContain('KOSSI');
  });

  it('checks the pieces to check from « Vérifier »', () => {
    const ifu = ifuToCheck();
    pieces([RCCM, ifu]);
    const verify = button('Vérifier (1)')!;
    expect(verify.getAttribute('aria-haspopup')).toBe('menu');
    click(verify);
    const menu = host.querySelector('[role="menu"]')!;
    expect(menu.contains(document.activeElement)).toBe(true);
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map(b => b.textContent))
      .toEqual(['Voir la pièce', 'Marquer vérifiée', 'Refuser', 'Remplacer le fichier', 'Modifier les dates', 'Supprimer']);
    click(Array.from(menu.querySelectorAll('[role="menuitem"]')).find(b => b.textContent === 'Marquer vérifiée')!);
    expect(api.setStatus).toHaveBeenCalledWith(ifu, 'verified');
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(verify);
  });

  it('moves in the « Vérifier » menu with the arrows, Home and End, and leaves it with Tab', () => {
    pieces([RCCM, ifuToCheck()]);
    const verify = button('Vérifier (1)')!;
    click(verify);
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(items.every(i => i.tabIndex === -1)).toBe(true);
    const key = (k: string) => act(() => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
    key('End');
    expect(document.activeElement).toBe(items[items.length - 1]);
    key('Home');
    expect(document.activeElement).toBe(items[0]);
    key('Tab');
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(verify);
  });

  it('says on the status line a reading to start again, without opening the list', () => {
    pieces([RCCM, kybDoc('ifu', {}, { status: 'pending', readStatus: 'failed' })]);
    expect(host.querySelector('.kyb-status')!.textContent).toContain('Lecture à relancer : Attestation IFU');
  });

  it('starts the readings to do again from the status line, for writers only', () => {
    const failed = kybDoc('ifu', {}, { status: 'pending', readStatus: 'failed' });
    pieces([RCCM, failed]);
    const again = host.querySelector<HTMLButtonElement>('.kyb-status .kyb-reread')!;
    expect(again.textContent).toBe('Relancer');
    expect(again.getAttribute('aria-label')).toBe('Relancer la lecture : Attestation IFU');
    click(again);
    expect(api.reread).toHaveBeenCalledWith(failed);
    expect(api.reread).toHaveBeenCalledTimes(1);
    pieces([RCCM, failed], NONE);
    expect(host.querySelector('.kyb-reread')).toBeNull();
    pieces([RCCM]);
    expect(host.querySelector('.kyb-reread')).toBeNull();
  });

  it('asks the client for the missing pieces', () => {
    pieces([RCCM]);
    click(button('Demander (6)')!);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Demander les pièces');
  });

  it('lists the pieces with their state and their actions, and reads a failed one again', () => {
    const failed = kybDoc('rib', {}, { readStatus: 'failed', status: 'pending' });
    pieces([RCCM, failed], ALL, 'PM', '/accounting/coffre?client=KB');
    const more = button('Voir les 2 pièces')!;
    expect(more.getAttribute('aria-expanded')).toBe('false');
    click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(more.textContent).toBe('Masquer les pièces');
    const rows = Array.from(host.querySelectorAll('.kyb-piece'));
    expect(rows.map(r => [r.querySelector('.kyb-piece-name')!.textContent, r.querySelector('.dt-status')!.textContent]))
      .toEqual([['Extrait RCCM', 'Vérifié'], ['Relevé d’identité bancaire (RIB)', 'À vérifier']]);
    expect(rows[1]!.querySelector('.kyb-piece-sub')!.textContent).toBe('lecture échouée');
    click(rows[1]!.querySelector('.kyb-more')!);
    const items = Array.from(host.querySelectorAll('[role="menuitem"]')).map(b => b.textContent);
    expect(items).toContain('Relancer la lecture');
    expect(items).toContain('Supprimer');
    click(Array.from(host.querySelectorAll('[role="menuitem"]')).find(b => b.textContent === 'Relancer la lecture')!);
    expect(api.reread).toHaveBeenCalledWith(failed);
    expect(Array.from(host.querySelectorAll('a')).find(a => a.textContent === 'Voir dans le Coffre')!.getAttribute('href'))
      .toBe('/accounting/coffre?client=KB');
  });

  it('opens the upload dialog with the piece picker', () => {
    pieces([RCCM]);
    click(button('Ajouter')!);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Ajouter une pièce');
    // The first piece still to provide
    expect(dialog.querySelector<HTMLSelectElement>('select')!.value).toBe('ifu');
  });

  it('gives an observer no write action', () => {
    pieces([RCCM, ifuToCheck(), kybDoc('rib', {}, { readStatus: 'failed' })], NONE);
    expect(buttons()).toEqual(['Voir les 3 pièces']);
    click(button('Voir les 3 pièces')!);
    click(host.querySelectorAll('.kyb-more')[2]!);
    expect(Array.from(host.querySelectorAll('[role="menuitem"]')).map(b => b.textContent)).toEqual(['Voir la pièce']);
  });

  it('keeps the message of a client asked for nothing', () => {
    pieces([], ALL, 'CC');
    expect(host.textContent).toContain('Aucun document demandé');
  });
});

function vaultSection(docs: VaultDocument[], kybListed?: ReadonlySet<string>) {
  act(() => {
    root.render(h(MemoryRouter, null, h(ClientVaultSection, {
      client: { code: 'KB', name: 'Kossi BTP' }, docs, kybListed,
      api: { open: vi.fn(async () => {}), uploadMany: vi.fn(async () => {}), queued: 0 } as never,
      invoiceRef: (id: string) => id, writable: false,
    })));
  });
}
const vaultTitles = () => Array.from(host.querySelectorAll('.cr-vault-title')).map(b => b.textContent);

describe('ClientVaultSection', () => {
  const own: VaultDocument = {
    ...kybToVault(RCCM, 'Extrait RCCM'), id: 'v1', source: 'vault', kind: 'recu', title: 'Reçu FAC-2026-0004',
    links: { clientCode: 'KB' }, uploadedAt: '2026-12-01T10:00:00Z',
  };

  it('lists the Coffre’s documents without the KYB pieces « Pièces KYB » lists', () => {
    vaultSection([kybToVault(RCCM, 'Extrait RCCM'), own], new Set([RCCM.id]));
    expect(vaultTitles()).toEqual(['Reçu FAC-2026-0004']);
    expect(host.querySelector('.cr-count')!.textContent).toBe('1');
    expect(host.textContent).not.toContain('via Dossier KYB');
  });

  it('hides every KYB file while the KYB list is loading, so none flashes here', () => {
    expect(kybListedIds(clientFacts(RECORD, 'PM', [], todayISO()), true)).toBeUndefined();
    vaultSection([kybToVault(RCCM, 'Extrait RCCM'), own], undefined);
    expect(vaultTitles()).toEqual(['Reçu FAC-2026-0004']);
    // Loaded: the ids « Pièces KYB » lists
    expect(kybListedIds(clientFacts(RECORD, 'PM', [RCCM], todayISO()), false)).toEqual(new Set([RCCM.id]));
  });

  it('keeps a KYB file the client’s type no longer asks for (« Pièces KYB » does not list it)', () => {
    // A PM become CC: « Pièces KYB » asks for nothing, its RCCM must stay reachable
    pieces([RCCM], ALL, 'CC');
    expect(host.textContent).toContain('Aucun document demandé');
    const listed = new Set(clientFacts(RECORD, 'CC', [RCCM], todayISO()).items.flatMap(i => (i.stored ? [i.stored.id] : [])));
    vaultSection([kybToVault(RCCM, 'Extrait RCCM'), own], listed);
    expect(vaultTitles()).toEqual(['Extrait RCCM', 'Reçu FAC-2026-0004']);
  });
});
