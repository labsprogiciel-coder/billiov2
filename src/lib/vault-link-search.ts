// « Rattacher à… » of the Coffre (board « Coffre », decided: a simple search, no automatic suggestion).
// What a document can be linked to from its row: a client, one of our invoices or an accounting entry,
// each found by what is typed, labelled as on the board:
//   Coris Bank                       client
//   FAC-2026-0087 · Coris Bank       facture · 128 000 F · 02/12
//   BQ-0198 · Frais Coris Bank       écriture · 12 500 F · 30/11
// Pure, tested in src/lib/tests/vault-link-search.test.ts.

import { fmt } from '@/data';
import type { VaultLink } from '@/lib/vault';
import { matchesQuery, shortDate } from '@/lib/vault-table';

export type LinkTargetKind = 'client' | 'facture' | 'écriture';

export interface LinkTarget {
  link: VaultLink;
  kind: LinkTargetKind;
  /** First line, bold: the client's name, « FAC-2026-0087 · Coris Bank », « BQ-0198 · Frais Coris Bank ». */
  title: string;
  /** How the green line names it: the client's name, the invoice's or the entry's number. */
  short: string;
  amount?: number;
  date?: string;
  /** Searched in, besides the title. */
  extra?: string;
}

export interface LinkSources {
  clients: { code: string; name: string }[];
  /** Issued invoices (drafts have no number and are left out by the page). */
  invoices: { id: string; ref: string; clientName: string; amount: number; issued: string }[];
  /** Accounting entries; null while they are not loaded. */
  entries: { id: string; piece: string; label: string; date: string; lines: { d: number }[] }[] | null;
}

export function linkTargets({ clients, invoices, entries }: LinkSources): LinkTarget[] {
  return [
    ...clients.map((c): LinkTarget => ({
      link: { key: 'clientCode', id: c.code }, kind: 'client', title: c.name, short: c.name, extra: c.code,
    })),
    ...invoices.map((i): LinkTarget => ({
      link: { key: 'invoiceId', id: i.id }, kind: 'facture', title: `${i.ref} · ${i.clientName}`, short: i.ref,
      amount: i.amount, date: i.issued, extra: i.id,
    })),
    ...(entries ?? []).map((e): LinkTarget => ({
      link: { key: 'journalEntryId', id: e.id }, kind: 'écriture',
      title: e.label ? `${e.piece} · ${e.label}` : e.piece, short: e.piece || 'l’écriture',
      amount: e.lines.reduce((s, l) => s + (l.d || 0), 0), date: e.date,
    })),
  ];
}

/** Results shown at most, and per kind, so one kind never hides the others. */
export const SEARCH_LIMIT = 9;
export const PER_KIND = 3;

/**
 * The targets whose title (or number) holds every word typed: clients, then invoices, then entries,
 * at most PER_KIND of each and SEARCH_LIMIT in all. Nothing until something is typed: no suggestion.
 */
export function searchLinkTargets(targets: LinkTarget[], query: string): LinkTarget[] {
  if (!query.trim()) return [];
  const out: LinkTarget[] = [];
  for (const kind of ['client', 'facture', 'écriture'] as LinkTargetKind[]) {
    out.push(...targets.filter(t => t.kind === kind && matchesQuery(`${t.title} ${t.extra ?? ''}`, query)).slice(0, PER_KIND));
  }
  return out.slice(0, SEARCH_LIMIT);
}

/** The grey line of a result: « client », « facture · 128 000 F · 02/12 ». */
export function linkTargetSub(t: LinkTarget, today?: string): string {
  return [
    t.kind,
    t.amount !== undefined ? `${fmt(Math.round(t.amount))}\u00a0F` : '',
    t.date ? shortDate(t.date, today) : '',
  ].filter(Boolean).join(' · ');
}
