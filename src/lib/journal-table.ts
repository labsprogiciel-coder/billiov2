// What the Journaux page shows (lot 4, board « Comptabilité », Proposé): the three
// figures with their grey line, the rows grouped « À comptabiliser » (unbalanced
// drafts first, then the oldest first) then « Comptabilisées » (latest first), the
// origin line under a label, and the texts of the green « Annuler » line. Free of
// React so it can be tested.

import type { JournalEntry } from '@/lib/accounting-data';
import type { StripItem } from '@/components/DataTable';
import { entrySource, isOpeningEntry } from '@/lib/ledger';
import { daysOverdue } from '@/lib/invoice-status';
import { deltaPct, deltaPill } from '@/lib/compare';
import { fmt, fmtCompact } from '@/data';

const NBSP = ' ';
const MONTH_ABBR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

export const entryDebit = (e: Pick<JournalEntry, 'lines'>) => e.lines.reduce((s, l) => s + l.d, 0);
export const entryCredit = (e: Pick<JournalEntry, 'lines'>) => e.lines.reduce((s, l) => s + l.c, 0);
/** Debit − credit, rounded to the franc; 0 when the entry balances. */
export const entryGap = (e: Pick<JournalEntry, 'lines'>) => Math.round(entryDebit(e) - entryCredit(e));
export const isBalanced = (e: Pick<JournalEntry, 'lines'>) => Math.abs(entryDebit(e) - entryCredit(e)) < 0.01;

/** How an entry is named in a line: its piece, else its label. */
export const entryRef = (e: Pick<JournalEntry, 'piece' | 'label'>) => e.piece.trim() || e.label;

/** « 05/12 » */
export const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

const plural = (n: number, one: string, many: string) => `${n}${NBSP}${n === 1 ? one : many}`;
const money = (n: number) => `${fmt(Math.round(n))}${NBSP}F${NBSP}CFA`;

export type JournalGroup = 'todo' | 'posted';
export const journalGroup = (e: Pick<JournalEntry, 'posted'>): JournalGroup => (e.posted ? 'posted' : 'todo');

/** Table order: drafts (unbalanced first, then oldest first), then posted entries, latest first. */
export function journalOrder<T extends JournalEntry>(entries: T[]): T[] {
  const drafts = entries.filter(e => !e.posted).sort((a, b) =>
    Number(isBalanced(a)) - Number(isBalanced(b)) || a.date.localeCompare(b.date) || a.piece.localeCompare(b.piece));
  const posted = entries.filter(e => e.posted).sort((a, b) => b.date.localeCompare(a.date) || b.piece.localeCompare(a.piece));
  return [...drafts, ...posted];
}

/** The grey line under a label: « origine : facture », or the piece typed by hand (« pièce BL-0457 »). */
export function entryOrigin(e: Pick<JournalEntry, 'piece' | 'journal'>): string {
  const source = entrySource(e);
  if (source === 'Saisie') return e.piece.trim() ? `pièce ${e.piece.trim()}` : 'saisie manuelle';
  return `origine : ${source.charAt(0).toLowerCase()}${source.slice(1)}`;
}

/** « Écart 25 000 F » */
export const gapLabel = (e: Pick<JournalEntry, 'lines'>) => `Écart ${fmt(Math.abs(entryGap(e)))}${NBSP}F`;

/** « 3 écritures · 1 840 000 F CFA · plus ancienne du 12/11 (25 j) » */
export function draftsSummary(drafts: JournalEntry[], today: string): string {
  if (!drafts.length) return 'rien à comptabiliser';
  const oldest = drafts.reduce((m, e) => (e.date < m ? e.date : m), drafts[0].date);
  return `${plural(drafts.length, 'écriture', 'écritures')} · ${money(drafts.reduce((s, e) => s + entryDebit(e), 0))} · plus ancienne du ${ddmm(oldest)} (${daysOverdue(oldest, today)}${NBSP}j)`;
}

export interface JournalFigures {
  drafts: { count: number; amount: number; oldest: string | null; oldestDays: number };
  /** Debit posted over the exercise; the month to date against the same days of last month. */
  movement: { total: number; month: number; previous: number; pct: number | null; prevMonth: number; year: number };
  /** Unbalanced entries, the first of them (table order) with its gap. */
  control: { count: number; first: { ref: string; gap: number } | null };
}

export function journalFigures(entries: JournalEntry[], today: string): JournalFigures {
  const drafts = entries.filter(e => !e.posted);
  const oldest = drafts.length ? drafts.reduce((m, e) => (e.date < m ? e.date : m), drafts[0].date) : null;

  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const day = today.slice(8, 10);
  const pm = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  const prefix = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
  const posted = entries.filter(e => e.posted && !isOpeningEntry(e));
  const sum = (list: JournalEntry[]) => list.reduce((s, e) => s + entryDebit(e), 0);
  const total = sum(posted.filter(e => e.date.startsWith(`${year}-`) && e.date <= today));
  const monthTotal = sum(posted.filter(e => e.date.startsWith(prefix(year, month)) && e.date <= today));
  // Same days of last month (1st to today's day), so an early-month figure isn't set against a whole month
  const previous = sum(posted.filter(e => e.date.startsWith(prefix(pm.y, pm.m)) && e.date.slice(8, 10) <= day));

  const unbalanced = journalOrder(entries).filter(e => !isBalanced(e));
  return {
    drafts: { count: drafts.length, amount: sum(drafts), oldest, oldestDays: oldest ? daysOverdue(oldest, today) : 0 },
    movement: { total, month: monthTotal, previous, pct: deltaPct(monthTotal, previous), prevMonth: pm.m, year },
    control: { count: unbalanced.length, first: unbalanced[0] ? { ref: entryRef(unbalanced[0]), gap: Math.abs(entryGap(unbalanced[0])) } : null },
  };
}

/** The three figures above the table, each with its grey line. */
export function journalStripItems(f: JournalFigures): StripItem[] {
  const pill = f.movement.pct === null ? undefined : deltaPill(f.movement.pct);
  return [
    {
      label: 'Brouillons', value: f.drafts.count, unit: f.drafts.count === 1 ? 'écriture' : 'écritures',
      note: f.drafts.oldest
        ? `${money(f.drafts.amount)} · plus ancien du ${ddmm(f.drafts.oldest)} (${f.drafts.oldestDays}${NBSP}j)`
        : 'tout est comptabilisé',
      tone: f.drafts.count ? undefined : 'good',
    },
    {
      label: 'Mouvement total', value: fmtCompact(f.movement.total), unit: 'F CFA',
      delta: pill ? { text: `${pill.text} vs ${MONTH_ABBR[f.movement.prevMonth - 1]}`, tone: pill.tone } : undefined,
      note: `comptabilisé depuis le 01/01/${f.movement.year}`,
    },
    {
      label: 'Contrôle', value: f.control.count, unit: f.control.count === 1 ? 'écart' : 'écarts',
      note: f.control.first
        ? `${f.control.first.ref} · ${fmt(f.control.first.gap)}${NBSP}F${f.control.count > 1 ? ` · +${f.control.count - 1}` : ''}`
        : 'toutes les écritures sont équilibrées',
      tone: f.control.count ? 'late' : 'good',
    },
  ];
}

/** The green line once « Comptabiliser » or « Supprimer » is clicked (sent after the delay). */
export function journalConfirm(kind: 'post' | 'delete', e: Pick<JournalEntry, 'piece' | 'label'>, seconds: number): { text: string; sub: string } {
  return kind === 'post'
    ? { text: `${entryRef(e)} comptabilisée`, sub: `Rejoint «${NBSP}Comptabilisées${NBSP}» dans ${seconds}${NBSP}s` }
    : { text: `Brouillon ${entryRef(e)} supprimé`, sub: `Retiré des journaux dans ${seconds}${NBSP}s` };
}
