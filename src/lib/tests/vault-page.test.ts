// @vitest-environment jsdom
// The Coffre, lot 4 (board « Coffre »): cards and chips that filter, « À traiter » before « Traités », the doubtful
// value corrected in place, « Rattacher à… » with its green line and « Annuler », Supprimer into the Corbeille
// (no confirmation window) with « Annuler », and the Corbeille's Restaurer.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldMeta, LinkKey, VaultDocument, VaultLink } from '@/lib/vault';
import type { TrashedDocument } from '@/lib/vault-trash';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const N = '\u00a0';
const ocr = (confidence: number): FieldMeta => ({ source: 'ocr', confidence, p_null: 0.01 });
const user: FieldMeta = { source: 'user', confidence: null, p_null: null };
const nowIso = () => new Date().toISOString();
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const ddmm = (iso: string) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`; };
const thisYear = new Date().getFullYear();

function doc(over: Partial<VaultDocument>): VaultDocument {
  return {
    id: 'x', kind: 'recu', title: 'x', fileName: 'x.jpg', filePath: 'org/x.jpg', mimeType: 'image/jpeg', sizeBytes: 10,
    fields: { amount_ttc: ocr(0.95) }, readStatus: 'read', links: {}, uploadedAt: nowIso(), source: 'vault', ...over,
  };
}

const store = vi.hoisted(() => ({
  docs: [] as VaultDocument[],
  trash: [] as TrashedDocument[],
  calls: [] as unknown[][],
}));

vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    orgId: 'org', showToast: vi.fn(), userRole: 'admin', userId: 'u1',
    clients: [{ code: 'C-CORIS', name: 'Coris Bank' }, { code: 'C-TOT', name: 'Total Ouaga' }],
    clientsMap: { 'C-CORIS': { name: 'Coris Bank' }, 'C-TOT': { name: 'Total Ouaga' } },
    invoices: [
      { id: 'inv-87', number: 'FAC-2026-0087', client: 'C-CORIS', amount: 128000, issued: `${thisYear}-12-02`, status: 'unpaid' },
      { id: 'inv-57', number: 'FAC-2026-0057', client: 'C-TOT', amount: 640000, issued: `${thisYear}-11-20`, status: 'paid' },
    ],
    quotes: [],
  }),
}));
const badges = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('@/lib/use-menu-badges', () => ({ refreshMenuBadges: badges.refresh }));
vi.mock('@/lib/use-permissions', () => ({ usePermissions: () => ({ writable: true, deletable: true }) }));
vi.mock('@/lib/api/accounting', () => ({
  fetchJournalEntries: vi.fn(async () => [
    { id: 'e-198', journal: 'BQ', date: `${thisYear}-11-30`, piece: 'BQ-0198', label: 'Frais Coris Bank', posted: true, lines: [{ acct: '627', d: 12500, c: 0 }] },
  ]),
}));
vi.mock('@/components/vault/VaultDrawer', async () => {
  const { createElement } = await import('react');
  return { default: (p: { doc: VaultDocument; onDelete: () => void }) => createElement('div', { 'data-drawer': p.doc.id }, createElement('button', { type: 'button', onClick: p.onDelete }, 'Supprimer du tiroir')) };
});
vi.mock('@/lib/use-documents', async () => {
  const { useState } = await import('react');
  return {
    useDocuments: () => {
      const [docs, setDocs] = useState(store.docs);
      const [trashed, setTrashed] = useState<TrashedDocument[] | null>(store.trash);
      const patch = (id: string, f: (d: VaultDocument) => VaultDocument) => setDocs(ds => ds.map(d => (d.id === id ? f(d) : d)));
      return {
        docs, trashed, loading: false, failed: false, reload: vi.fn(), supplierBills: [], queued: 0,
        uploadMany: vi.fn(), reread: vi.fn(), url: vi.fn(), open: vi.fn(),
        correct: async (d: VaultDocument, key: string, raw: string, opts: unknown) => {
          store.calls.push(['correct', d.id, key, raw, opts]);
          patch(d.id, x => ({ ...x, amountTtc: Number(raw.replace(/\D/g, '')), readStatus: 'read', fields: { ...x.fields, [key]: user } }));
          return true;
        },
        link: async (d: VaultDocument, l: VaultLink, opts: unknown) => {
          store.calls.push(['link', d.id, l, opts]);
          patch(d.id, x => ({ ...x, links: { ...x.links, [l.key]: l.id } }));
          return true;
        },
        unlink: async (d: VaultDocument, key: LinkKey) => {
          store.calls.push(['unlink', d.id, key]);
          patch(d.id, x => ({ ...x, links: { ...x.links, [key]: undefined } }));
          return true;
        },
        trash: async (d: VaultDocument) => {
          store.calls.push(['trash', d.id]);
          const gone = { ...d, deletedAt: nowIso() };
          setDocs(ds => ds.filter(x => x.id !== d.id));
          setTrashed(t => [gone, ...(t ?? [])]);
          return gone;
        },
        restore: async (d: VaultDocument) => {
          store.calls.push(['restore', d.id]);
          const back: VaultDocument = { ...d };
          delete (back as Partial<TrashedDocument>).deletedAt;
          setTrashed(t => (t ?? []).filter(x => x.id !== d.id));
          setDocs(ds => [back, ...ds.filter(x => x.id !== d.id)]);
          return back;
        },
      };
    },
  };
});

import VaultPage from '@/pages/accounting/VaultPage';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  store.calls.length = 0;
  badges.refresh.mockClear();
  store.docs = [
    doc({ id: 'tot', title: 'Reçu Total Ouaga 2000', supplierName: 'Total Ouaga 2000', readStatus: 'to_check', amountTtc: 45500, fields: { amount_ttc: ocr(0.5) }, docDate: `${thisYear}-12-05`, links: { clientCode: 'C-TOT' } }),
    doc({ id: 'coris', kind: 'releve', title: 'Relevé Coris Bank novembre', supplierName: 'Coris Bank', amountTtc: 128000, uploadedAt: daysAgo(1) }),
    doc({ id: 'cimaf', kind: 'facture_fournisseur', title: 'Facture CIMAF', supplierName: 'CIMAF', amountTtc: 640000, uploadedAt: daysAgo(0) }),
    doc({ id: 'bl', kind: 'facture_fournisseur', title: 'BL-0457 CIMAF', docDate: `${thisYear}-11-28`, amountTtc: 640000, links: { invoiceId: 'inv-57' }, uploadedByName: 'Issa T.', fields: {} }),
  ];
  store.trash = [{ ...doc({ id: 'shell', title: 'Photo reçu Shell', amountTtc: 12000 }), deletedAt: daysAgo(3) }];
  vi.spyOn(window, 'confirm');
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const render = async () => { await act(async () => root.render(h(MemoryRouter, null, h(VaultPage)))); };
const $ = <T extends Element = HTMLElement>(sel: string, within: ParentNode = document) => within.querySelector<T>(sel)!;
const $$ = (sel: string, within: ParentNode = document) => Array.from(within.querySelectorAll<HTMLElement>(sel));
const button = (label: string, within: ParentNode = document) =>
  Array.from(within.querySelectorAll<HTMLButtonElement>('button')).find(b => b.getAttribute('aria-label')?.startsWith(label) || b.textContent?.trim().startsWith(label))!;
const rowOf = (name: string) => $$('tbody tr').find(r => r.textContent?.includes(name))!;
const names = () => $$('tbody tr:not(.dt-group-head)').map(r => r.querySelector('.vault-name')?.textContent ?? r.querySelector('.confirm-main')?.textContent ?? '');
const chipLabels = () => $$('.vault-toolbar .dt-chip').map(c => c.textContent);
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event('input', { bubbles: true })); });
}
const key = async (el: HTMLElement, k: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };

describe('VaultPage', () => {
  it('shows the cards with their « sur quoi » line, and the chips whose counters filter', async () => {
    await render();
    const cards = $$('.vault-card').map(c => c.textContent);
    expect(cards[0]).toBe('À vérifier1documentvaleurs lues par l’IA avec un doute');
    expect(cards[1]).toBe('Non rattachés2documentsni client, ni facture, ni écriture');
    expect(cards[2]).toContain('Ajoutés ce mois');
    expect(cards[2]).toContain('lus sans doute');
    expect(chipLabels()).toEqual(['Tous', 'À vérifier (1)', 'Non rattachés (2)', 'Factures fournisseur', 'Reçus', 'Relevés', 'Corbeille (1)']);
  });

  it('lists what waits first: to check, then unlinked, then the rest by date', async () => {
    await render();
    expect($$('.dt-group-label').map(e => e.textContent)).toEqual(['À traiter', 'Traités']);
    expect($$('.dt-group-sum').map(e => e.textContent)).toEqual([`1${N}à vérifier · 2${N}non rattachés`, `1${N}document · par date`]);
    expect(names()).toEqual(['Reçu Total Ouaga 2000', 'Facture CIMAF', 'Relevé Coris Bank novembre', 'BL-0457 CIMAF']);
    expect($$('thead th').map(t => t.textContent)).toEqual(['Document', 'Type', 'Date', 'Montant TTC', 'Rattaché à', 'Actions']);
    const tot = rowOf('Reçu Total');
    expect(tot.textContent).toContain('lu par l’IA · montant incertain');
    expect($('.vault-inline', tot).textContent).toBe(`45${N}500${N}Fà vérifier`);
    expect(rowOf('BL-0457').textContent).toContain('ajouté par Issa T.');
    expect(rowOf('BL-0457').textContent).toContain('Facture FAC-2026-0057');
    expect(rowOf('BL-0457').textContent).toContain('28/11');
  });

  it('filters from a card or a chip, and back to all', async () => {
    await render();
    await act(async () => { $$('.vault-card-btn')[0]!.click(); });
    expect(names()).toEqual(['Reçu Total Ouaga 2000']);
    expect($('.vault-toolbar .dt-chip[aria-pressed="true"]').textContent).toBe('À vérifier (1)');
    expect($$('.vault-card-btn')[0]!.getAttribute('aria-pressed')).toBe('true');
    await act(async () => { $$('.vault-card-btn')[0]!.click(); });
    expect(names()).toHaveLength(4);
    await act(async () => { button('Relevés').click(); });
    expect(names()).toEqual(['Relevé Coris Bank novembre']);
    await act(async () => { button('Tous').click(); });
    type($('.vault-toolbar input[type="search"]'), 'cimaf');
    expect(names()).toEqual(['Facture CIMAF', 'BL-0457 CIMAF']);
  });

  it('corrects the doubtful value in place: Entrée saves, Échap cancels, a wrong amount says why', async () => {
    await render();
    await act(async () => { button('Montant TTC de Reçu Total').click(); });
    let input = $<HTMLInputElement>('input[aria-label="Montant TTC de Reçu Total Ouaga 2000"]');
    type(input, '46 500');
    await key(input, 'Escape');
    expect(store.calls).toEqual([]);
    expect($('.vault-inline', rowOf('Reçu Total')).textContent).toContain(`45${N}500`);

    await act(async () => { button('Montant TTC de Reçu Total').click(); });
    input = $<HTMLInputElement>('input[aria-label="Montant TTC de Reçu Total Ouaga 2000"]');
    type(input, 'abc');
    await key(input, 'Enter');
    expect($('[role="alert"]', rowOf('Reçu Total')).textContent).toBe('Saisissez un montant en F CFA.');
    expect(store.calls).toEqual([]);
    type(input, '46 500');
    await key(input, 'Enter');
    expect(store.calls).toEqual([['correct', 'tot', 'amount_ttc', '46 500', { silent: true }]]);
    expect(badges.refresh).toHaveBeenCalledTimes(1);
    // No doubt left: it joins « Traités »
    expect(rowOf('Reçu Total').querySelector('.vault-inline')).toBeNull();
    expect($$('.dt-group-sum')[0]!.textContent).toBe(`2${N}non rattachés`);
  });

  it('links an unlinked document with a simple search, confirms in the row, and « Annuler » unlinks', async () => {
    await render();
    await act(async () => { button('Rattacher Relevé Coris Bank novembre').click(); });
    const input = $<HTMLInputElement>('.vault-pick-pop input');
    // nothing suggested before something is typed
    expect($$('.vault-pick-opt')).toHaveLength(0);
    expect($('.vault-pick-pop').textContent).toContain('Tapez un nom');
    type(input, 'Coris');
    expect($$('.vault-pick-opt').map(o => o.textContent)).toEqual([
      'Coris Bankclient',
      `FAC-2026-0087 · Coris Bankfacture · 128${N}000${N}F · 02/12`,
      `BQ-0198 · Frais Coris Bankécriture · 12${N}500${N}F · 30/11`,
    ]);
    await key(input, 'ArrowDown');
    await key(input, 'Enter');
    expect(store.calls).toEqual([['link', 'coris', { key: 'invoiceId', id: 'inv-87' }, { silent: true }]]);
    expect(document.querySelector('.vault-pick-pop')).toBeNull();
    // The green line holds the row in « À traiter » for now
    const line = $('.vault-line .confirm-line');
    expect(line.textContent).toContain('Relevé Coris Bank rattaché à FAC-2026-0087');
    expect(line.textContent).toContain(`Rejoint «${N}Traités${N}» dans 8${N}s`);
    expect($$('.dt-group-sum')[0]!.textContent).toBe(`1${N}à vérifier · 2${N}non rattachés`);
    await act(async () => { button('Annuler', line).click(); });
    expect(store.calls[1]).toEqual(['unlink', 'coris', 'invoiceId']);
    expect(document.querySelector('.vault-line')).toBeNull();
    expect(button('Rattacher Relevé Coris Bank novembre')).toBeTruthy();
  });

  it('moves the linked row to « Traités » once its line has gone', async () => {
    vi.useFakeTimers();
    await render();
    await act(async () => { button('Rattacher Facture CIMAF').click(); });
    type($<HTMLInputElement>('.vault-pick-pop input'), 'coris bank');
    await act(async () => { $$('.vault-pick-opt')[0]!.click(); });
    expect(store.calls[0]).toEqual(['link', 'cimaf', { key: 'clientCode', id: 'C-CORIS' }, { silent: true }]);
    expect($('.vault-line').textContent).toContain('Facture fournisseur CIMAF rattachée à Coris Bank');
    await act(async () => { vi.advanceTimersByTime(8000); });
    expect(document.querySelector('.vault-line')).toBeNull();
    expect($$('.dt-group-sum').map(e => e.textContent)).toEqual([`1${N}à vérifier · 1${N}non rattaché`, `2${N}documents · par date`]);
    expect(rowOf('Facture CIMAF').textContent).toContain('Coris Bank');
  });

  it('Supprimer puts the document in the Corbeille without asking, and « Annuler » restores it', async () => {
    await render();
    const bar = $('[role="group"]', rowOf('Facture CIMAF'));
    expect($$('button', bar).map(b => b.getAttribute('aria-label'))).toEqual(['Voir', 'Supprimer']);
    await act(async () => { button('Supprimer', bar).click(); });
    expect(window.confirm).not.toHaveBeenCalled();
    expect(store.calls).toEqual([['trash', 'cimaf']]);
    const line = $('.vault-line .confirm-line');
    expect(line.textContent).toContain('Facture fournisseur CIMAF déplacée dans la corbeille');
    const purge = new Date(Date.now() + 15 * 86_400_000).toISOString();
    expect(line.textContent).toContain(`Supprimée définitivement le ${ddmm(purge)} (dans 15${N}jours)`);
    // Counted once: still a live row under its line, not yet in the Corbeille
    expect(chipLabels()).toContain('Corbeille (1)');
    expect(chipLabels()).toContain('Non rattachés (2)');
    expect(badges.refresh).toHaveBeenCalledTimes(1);
    await act(async () => { button('Annuler', line).click(); });
    expect(store.calls[1]).toEqual(['restore', 'cimaf']);
    expect(chipLabels()).toContain('Corbeille (1)');
    expect(names()).toContain('Facture CIMAF');
    expect(badges.refresh).toHaveBeenCalledTimes(2);
  });

  it('a trashed document joins the Corbeille once its line goes, even if its row was filtered out meanwhile', async () => {
    vi.useFakeTimers();
    await render();
    await act(async () => { button('Supprimer', $('[role="group"]', rowOf('Facture CIMAF'))).click(); });
    // The row leaves the screen (search) while its line counts down
    type($('.vault-toolbar input[type="search"]'), 'coris');
    expect(document.querySelector('.vault-line')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(8000); });
    expect(chipLabels()).toContain('Corbeille (2)');
    expect(chipLabels()).toContain('Non rattachés (1)');
    type($('.vault-toolbar input[type="search"]'), '');
    expect(names()).not.toContain('Facture CIMAF');
    expect(document.querySelector('.vault-line')).toBeNull();
  });

  it('a link whose row is filtered out still moves it to « Traités » on time', async () => {
    vi.useFakeTimers();
    await render();
    await act(async () => { button('Rattacher Facture CIMAF').click(); });
    type($<HTMLInputElement>('.vault-pick-pop input'), 'coris bank');
    await act(async () => { $$('.vault-pick-opt')[0]!.click(); });
    expect(badges.refresh).toHaveBeenCalledTimes(1);
    await act(async () => { button('Relevés').click(); });
    expect(document.querySelector('.vault-line')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(8000); });
    await act(async () => { button('Tous').click(); });
    expect(document.querySelector('.vault-line')).toBeNull();
    expect($$('.dt-group-sum').map(e => e.textContent)).toEqual([`1${N}à vérifier · 1${N}non rattaché`, `2${N}documents · par date`]);
  });

  it('the drawer’s Supprimer goes to the Corbeille too', async () => {
    await render();
    await act(async () => { button('Voir', rowOf('BL-0457')).click(); });
    expect($('[data-drawer]').getAttribute('data-drawer')).toBe('bl');
    await act(async () => { button('Supprimer du tiroir').click(); });
    expect(store.calls).toEqual([['trash', 'bl']]);
    expect(document.querySelector('[data-drawer]')).toBeNull();
    expect($('.vault-line').textContent).toContain(`Document «${N}BL-0457 CIMAF${N}» déplacé dans la corbeille`);
  });

  it('the Corbeille lists the trash with the day it is erased, and Restaurer', async () => {
    await render();
    await act(async () => { button('Corbeille').click(); });
    expect(names()).toEqual(['Photo reçu Shell']);
    expect($$('.dt-group-label')).toHaveLength(0);
    const row = rowOf('Photo reçu Shell');
    expect(row.textContent).toContain(`Supprimé définitivement le ${ddmm(new Date(Date.now() + 12 * 86_400_000).toISOString())} (dans 12${N}jours)`);
    expect($$('[role="group"] button', row).map(b => b.getAttribute('aria-label'))).toEqual(['Restaurer']);
    await act(async () => { button('Restaurer', row).click(); });
    expect(store.calls).toEqual([['restore', 'shell']]);
    expect($('.vault-line').textContent).toContain(`Document «${N}Photo reçu Shell${N}» restauré`);
    // the row keeps its place under its line until the line goes, and is counted once
    expect(chipLabels()).toContain('Corbeille (1)');
    expect(badges.refresh).toHaveBeenCalledTimes(1);
    await act(async () => { button('Tous').click(); });
    expect(names().some(n => n.includes('Photo reçu Shell'))).toBe(false);
  });
});
