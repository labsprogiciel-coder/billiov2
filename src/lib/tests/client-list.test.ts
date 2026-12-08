import { describe, expect, it } from 'vitest';
import type { ClientRow } from '@/lib/client-table';
import {
  agoText, balanceNote, cardPosition, clientCard, clientGroup, clientGroupSummary, clientsCsvHeader, clientsCsvRows, clientsFooter, lateShareText,
  orderClients, yearDelta,
} from '@/lib/client-list';

const NB = ' ';
const c = (name: string, over: Partial<ClientRow> = {}): ClientRow => ({
  code: name, av: 'av-a', name, contact: '', email: '', phone: '', city: 'Ouagadougou', invoices: 0, billed: 0, status: 'active',
  invoicedYear: 0, invoicedPrevYear: 0, paidYear: 0, invoicedAll: 0, paid: 0, balance: 0, late: false, lateBalance: 0,
  openInvoices: 0, lateInvoices: 0, oldestLate: null, lastInvoice: null, avgDaysToPay: null, ...over,
});

describe('groups and order', () => {
  it('puts the late clients first, the most late on top, then balances, then by name', () => {
    const rows = [
      c('Librairie Mercure'), c('atelier Tanga', { balance: 300_000 }), c('KOSSI BTP', { balance: 1_100_000, late: true, lateBalance: 200_000 }),
      c('SONABHY', { balance: 2_450_000, late: true, lateBalance: 1_200_000 }), c('Bâtiments du Faso'), c('Zoom', { balance: 900_000 }),
    ];
    expect(orderClients(rows).map(r => r.name)).toEqual(['SONABHY', 'KOSSI BTP', 'Zoom', 'atelier Tanga', 'Bâtiments du Faso', 'Librairie Mercure']);
    expect(rows.map(clientGroup)).toEqual(['clear', 'balance', 'late', 'late', 'clear', 'balance']);
  });
  it('sums each group in its header', () => {
    expect(clientGroupSummary('late', [{ lateBalance: 4_900_000 }, { lateBalance: 1_200_000 }])).toBe(`2 clients · 6${NB}100${NB}000${NB}F${NB}CFA`);
    expect(clientGroupSummary('balance', [{ lateBalance: 0 }])).toBe('1 client');
    expect(clientGroupSummary('clear', [{ lateBalance: 0 }, { lateBalance: 0 }])).toBe('2 clients · ordre alphabétique');
  });
});

describe('cells and footer', () => {
  it('says how much of the balance is late, on how many invoices', () => {
    expect(balanceNote(c('A', { balance: 2_450_000, late: true, lateBalance: 1_200_000, openInvoices: 3 })))
      .toEqual({ text: `dont 1${NB}200${NB}000 en retard · 3${NB}fact.`, late: true });
    expect(balanceNote(c('A', { balance: 300_000, openInvoices: 1 }))).toEqual({ text: `à jour · 1${NB}fact.`, late: false });
    expect(balanceNote(c('A'))).toBeNull();
  });
  it('compares the year with the one before, only when there was one', () => {
    expect(yearDelta(c('A', { invoicedYear: 14_850_000, invoicedPrevYear: 12_170_000 }), 2026)).toEqual({ text: `+22${NB}% vs 2025`, tone: 'good' });
    expect(yearDelta(c('A', { invoicedYear: 800, invoicedPrevYear: 1000 }), 2026)).toEqual({ text: `−20${NB}% vs 2025`, tone: 'late' });
    expect(yearDelta(c('A', { invoicedYear: 800 }), 2026)).toBeNull();
  });
  it('totals the balance and the late part of the listed clients', () => {
    const f = clientsFooter([c('A', { balance: 100, late: true, lateBalance: 60 }), c('B', { balance: 50 }), c('C', { balance: 10, late: true, lateBalance: 10 })]);
    expect(f).toEqual({ due: 160, late: 70, lateClients: 2 });
    expect(lateShareText(f)).toBe('dont 70 en retard chez 2 clients');
    expect(lateShareText({ late: 5, lateClients: 1 })).toBe('dont 5 en retard chez 1 client');
  });
});

describe('clientCard', () => {
  const sonabhy = c('SONABHY', {
    balance: 2_450_000, late: true, lateBalance: 1_200_000, invoicedYear: 14_850_000, paidYear: 12_400_000,
    avgDaysToPay: 40.6, lastInvoice: { id: 'x', ref: 'FAC-2026-0142', issued: '2026-11-28' },
  });
  it('gives the lines of the board', () => {
    const card = clientCard(sonabhy, { year: 2026, termDays: 30, today: '2026-12-07' });
    expect(card).toEqual({
      name: 'SONABHY', city: 'Ouagadougou', status: { label: 'Actif', tone: 'good' }, balance: 2_450_000,
      latePill: `dont 1${NB}200${NB}000 en retard`,
      paidLine: `Payé 12${NB}400${NB}000 sur 14${NB}850${NB}000 facturés en 2026`,
      delay: { avg: `41${NB}j`, terms: `vous accordez 30${NB}j` },
      last: { ref: 'FAC-2026-0142', ago: `il y a 9${NB}j` },
    });
  });
  it('leaves out what it does not know', () => {
    const card = clientCard(c('Prospect', { city: '—', status: 'lead' }), { year: 2026, termDays: null, today: '2026-12-07' });
    expect(card).toMatchObject({ city: null, status: { label: 'Prospect' }, latePill: null, paidLine: 'Rien facturé en 2026', delay: null, last: null });
    expect(clientCard(sonabhy, { year: 2026, termDays: null, today: '2026-12-07' }).delay).toEqual({ avg: `41${NB}j`, terms: null });
  });
  it('says how long ago', () => {
    expect(agoText('2026-12-07', '2026-12-07')).toBe('aujourd’hui');
    expect(agoText('2026-12-06', '2026-12-07')).toBe('hier');
    expect(agoText('2026-10-07', '2026-12-07')).toBe(`il y a 61${NB}j`);
  });
});

describe('cardPosition', () => {
  const view = { width: 1280, height: 800 };
  const card = { width: 330, height: 200 };
  it('goes under the avatar', () => {
    expect(cardPosition({ top: 100, bottom: 126, left: 300 }, card, view)).toEqual({ top: 132, left: 296 });
  });
  it('goes above it near the bottom of the window', () => {
    expect(cardPosition({ top: 700, bottom: 726, left: 300 }, card, view)).toEqual({ top: 494, left: 296 });
  });
  it('stays inside the window at the sides', () => {
    expect(cardPosition({ top: 100, bottom: 126, left: 1200 }, card, view).left).toBe(1280 - 330 - 8);
    expect(cardPosition({ top: 100, bottom: 126, left: 2 }, card, view).left).toBe(8);
  });
});

describe('« Exporter » (CSV of the client list)', () => {
  it('names the year of « Facturé » in the header', () => {
    expect(clientsCsvHeader(2026)).toEqual([
      'Code', 'Client', 'Contact', 'E-mail', 'Téléphone', 'Ville', 'Pays', 'IFU', 'RCCM', 'Statut',
      'Facturé 2026 (F CFA)', 'Solde dû (F CFA)', 'Dont en retard (F CFA)', 'Factures en retard',
    ]);
  });

  it('keeps the list order, writes the status in French and the amounts as plain numbers', () => {
    const rows = [
      c('Librairie Mercure', { code: 'C-3', status: 'lead', contact: '—', email: '—', invoicedYear: 0 }),
      c('SONABHY', {
        code: 'C-1', contact: 'Awa Bamba', email: 'awa@sonabhy.bf', phone: '70 00 00 00', country: 'Burkina Faso', ifu: '00012345 B',
        rccm: 'BF-OUA-2021-B-1', invoicedYear: 3_000_000, balance: 2_450_000, late: true, lateBalance: 1_200_000, lateInvoices: 2,
      }),
      c('Zoom', { code: 'C-2', status: 'inactive', balance: 900_000, invoicedYear: 900_000 }),
    ];
    expect(clientsCsvRows(rows)).toEqual([
      ['C-1', 'SONABHY', 'Awa Bamba', 'awa@sonabhy.bf', '70 00 00 00', 'Ouagadougou', 'Burkina Faso', '00012345 B', 'BF-OUA-2021-B-1', 'Actif', 3_000_000, 2_450_000, 1_200_000, 2],
      ['C-2', 'Zoom', '', '', '', 'Ouagadougou', '', '', '', 'Inactif', 900_000, 900_000, 0, 0],
      ['C-3', 'Librairie Mercure', '', '', '', 'Ouagadougou', '', '', '', 'Prospect', 0, 0, 0, 0],
    ]);
  });
});
