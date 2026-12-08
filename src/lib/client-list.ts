// The Contacts list, lot 3 (« les mauvais payeurs en haut, la carte au survol »):
// the urgency groups and their order, the two-line cells, the footer and the
// lines of the card shown when the client's avatar is hovered or focused.
// Plain data from the client figures (src/lib/client-table.ts), so it is tested
// without the page.

import { fmt } from '@/data';
import { deltaPct, deltaPill, type DeltaTone } from '@/lib/compare';
import type { ClientRow } from '@/lib/client-table';

const NBSP = ' ';
/** « 450 000 F CFA », the unit kept on the number's line. */
const fcfa = (n: number) => `${fmt(n)}${NBSP}F${NBSP}CFA`;
const days = (n: number) => `${n}${NBSP}j`;
const clients = (n: number) => `${n} ${n === 1 ? 'client' : 'clients'}`;

export type ClientGroup = 'late' | 'balance' | 'clear';

/** The client's group: some of its balance is late, it owes something, or it is up to date. */
export function clientGroup(c: Pick<ClientRow, 'late' | 'balance'>): ClientGroup {
  if (c.late) return 'late';
  return c.balance > 0 ? 'balance' : 'clear';
}

export const CLIENT_GROUPS: { key: ClientGroup; label: string }[] = [
  { key: 'late', label: 'En retard' },
  { key: 'balance', label: 'Avec solde' },
  { key: 'clear', label: 'À jour' },
];

const RANK: Record<ClientGroup, number> = { late: 0, balance: 1, clear: 2 };
const byName = (a: Pick<ClientRow, 'name'>, b: Pick<ClientRow, 'name'>) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });

/**
 * The default order: late clients first (the most late first), then the ones
 * with a balance (the largest first), then those up to date by name.
 */
export function orderClients<T extends Pick<ClientRow, 'late' | 'balance' | 'lateBalance' | 'name'>>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ga = clientGroup(a), gb = clientGroup(b);
    if (ga !== gb) return RANK[ga] - RANK[gb];
    if (ga === 'late' && a.lateBalance !== b.lateBalance) return b.lateBalance - a.lateBalance;
    if (ga === 'balance' && a.balance !== b.balance) return b.balance - a.balance;
    return byName(a, b);
  });
}

/** The context after a group's header: « 4 clients · 6 100 000 F CFA », « 6 clients », « 28 clients · ordre alphabétique ». */
export function clientGroupSummary(key: ClientGroup, rows: Pick<ClientRow, 'lateBalance'>[]): string {
  if (key === 'late') return `${clients(rows.length)} · ${fcfa(rows.reduce((s, c) => s + c.lateBalance, 0))}`;
  if (key === 'clear') return `${clients(rows.length)} · ordre alphabétique`;
  return clients(rows.length);
}

/** The grey line under « Solde dû »: « dont 1 200 000 en retard · 3 fact. » or « à jour · 1 fact. »; null without a balance. */
export function balanceNote(c: Pick<ClientRow, 'balance' | 'late' | 'lateBalance' | 'openInvoices'>): { text: string; late: boolean } | null {
  if (c.balance <= 0) return null;
  const count = c.openInvoices > 0 ? ` · ${c.openInvoices}${NBSP}fact.` : '';
  return c.late
    ? { text: `dont ${fmt(c.lateBalance)} en retard${count}`, late: true }
    : { text: `à jour${count}`, late: false };
}

/** The pill under « Facturé <année> »: « +22 % vs 2025 »; null without anything invoiced the year before. */
export function yearDelta(c: Pick<ClientRow, 'invoicedYear' | 'invoicedPrevYear'>, year: number): { text: string; tone: DeltaTone } | null {
  const pct = deltaPct(c.invoicedYear, c.invoicedPrevYear);
  if (pct === null) return null;
  const pill = deltaPill(pct);
  return { text: `${pill.text} vs ${year - 1}`, tone: pill.tone };
}

/** The footer's figures over the listed clients: what they owe, and how much of it is late at how many. */
export function clientsFooter(rows: Pick<ClientRow, 'balance' | 'lateBalance' | 'late'>[]): { due: number; late: number; lateClients: number } {
  let due = 0, late = 0, lateClients = 0;
  for (const c of rows) {
    due += c.balance;
    if (c.late) { late += c.lateBalance; lateClients += 1; }
  }
  return { due, late, lateClients };
}

/** « dont 6 100 000 en retard chez 4 clients ». */
export function lateShareText(f: { late: number; lateClients: number }): string {
  return `dont ${fmt(f.late)} en retard chez ${clients(f.lateClients)}`;
}

/** « aujourd’hui », « hier », « il y a 9 j ». */
export function agoText(day: string, today: string): string {
  const n = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(day + 'T00:00:00Z')) / 86_400_000);
  if (!Number.isFinite(n) || n <= 0) return 'aujourd’hui';
  if (n === 1) return 'hier';
  return `il y a ${days(n)}`;
}

const STATUS: Record<ClientRow['status'], { label: string; tone: 'good' | 'muted' }> = {
  active: { label: 'Actif', tone: 'good' },
  lead: { label: 'Prospect', tone: 'muted' },
  inactive: { label: 'Inactif', tone: 'muted' },
};

export interface ClientCard {
  name: string;
  /** Its town, when known. */
  city: string | null;
  status: { label: string; tone: 'good' | 'muted' };
  balance: number;
  /** Red pill after the balance: « dont 1 200 000 en retard »; null when nothing is late. */
  latePill: string | null;
  /** Grey line: « Payé 12 400 000 sur 14 850 000 facturés en 2026 ». */
  paidLine: string;
  /** « 41 j » and « vous accordez 30 j » (null without known terms); null without any invoice settled lately. */
  delay: { avg: string; terms: string | null } | null;
  /** « FAC-2026-0142 » and « il y a 9 j »; null without any issued invoice. */
  last: { ref: string; ago: string } | null;
}

/**
 * The lines of a client's card.
 * @param termDays the payment terms in days (null when unknown: the line leaves them out)
 */
export function clientCard(c: ClientRow, opts: { year: number; termDays: number | null; today: string }): ClientCard {
  const city = c.city && c.city.trim() && c.city !== '—' ? c.city : null;
  const avg = c.avgDaysToPay === null ? null : Math.round(c.avgDaysToPay);
  const terms = opts.termDays === null ? null : opts.termDays === 0 ? 'paiement à réception' : `vous accordez ${days(opts.termDays)}`;
  return {
    name: c.name,
    city,
    status: STATUS[c.status] ?? STATUS.active,
    balance: c.balance,
    latePill: c.late && c.lateBalance > 0 ? `dont ${fmt(c.lateBalance)} en retard` : null,
    paidLine: c.invoicedYear > 0
      ? `Payé ${fmt(c.paidYear)} sur ${fmt(c.invoicedYear)} facturés en ${opts.year}`
      : `Rien facturé en ${opts.year}`,
    delay: avg === null ? null : { avg: days(avg), terms },
    last: c.lastInvoice ? { ref: c.lastInvoice.ref, ago: agoText(c.lastInvoice.issued, opts.today) } : null,
  };
}

/** Room kept between the client's card and the window's edges, in px. */
const MARGIN = 8;

/** Where the card goes: under the anchor, or above when it would pass the bottom; kept inside the window. */
export function cardPosition(
  anchor: { top: number; bottom: number; left: number },
  card: { width: number; height: number },
  view: { width: number; height: number },
): { top: number; left: number } {
  const below = anchor.bottom + 6;
  const above = anchor.top - 6 - card.height;
  const top = below + card.height <= view.height - MARGIN || above < MARGIN ? below : above;
  const left = Math.min(Math.max(anchor.left - 4, MARGIN), Math.max(MARGIN, view.width - card.width - MARGIN));
  return { top: Math.max(MARGIN, top), left };
}

const STATUS_LABEL: Record<ClientRow['status'], string> = { active: 'Actif', lead: 'Prospect', inactive: 'Inactif' };
/** A field typed as « — » when left empty is empty in the file. */
const blank = (v: string | undefined) => (!v || v === '—' ? '' : v);

/** « Exporter » on the Contacts page: the header of the CSV, with the year of « Facturé ». */
export function clientsCsvHeader(year: number): string[] {
  return [
    'Code', 'Client', 'Contact', 'E-mail', 'Téléphone', 'Ville', 'Pays', 'IFU', 'RCCM', 'Statut',
    `Facturé ${year} (F CFA)`, 'Solde dû (F CFA)', 'Dont en retard (F CFA)', 'Factures en retard',
  ];
}

/** Its rows, in the list's order (late first, then balances, then by name). Amounts are plain numbers for Excel. */
export function clientsCsvRows(rows: ClientRow[]): (string | number)[][] {
  return orderClients(rows).map(c => [
    c.code, c.name, blank(c.contact), blank(c.email), blank(c.phone), blank(c.city), blank(c.country), blank(c.ifu), blank(c.rccm),
    STATUS_LABEL[c.status], c.invoicedYear, c.balance, c.lateBalance, c.lateInvoices,
  ]);
}
