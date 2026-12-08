// What waits, seen from the top bar (lot 4, board « Comptabilité », Proposé). A pill
// on « Comptabilité » counts what waits there (drafts to post, tax returns late or
// due within 45 days, Coffre documents to check or to link, last month to close);
// one on « Facturation » counts the late invoices. Orange when things wait, red
// only when something is late (an invoice, a tax return). In the menus, a page's
// hint says what waits there; otherwise it keeps its usual text. A figure that
// could not be read (query failed, plan without the page) is left out, never 0.
// A tax deadline only reads late within LATE_WINDOW_DAYS of its date (tax-calendar.ts): the
// older unmarked ones may have been declared before Billio (or before the marks were shared), so
// they are unknown, not late.

import type { Deadline } from '@/lib/tax-calendar';
import { MONTH_FR, lateSplit, taxMenuHint, toDeclare } from '@/lib/tax-calendar';
import { fmt } from '@/data';

const NBSP = ' ';
const plural = (n: number, one: string, many: string) => `${n}${NBSP}${n === 1 ? one : many}`;

export type BadgeTone = 'late' | 'wait';

export interface AreaBadge {
  count: number;
  tone: BadgeTone;
  /** Accessible name, e.g. « 7 éléments en attente, dont 1 en retard ». */
  label: string;
}

export interface MenuHint { text: string; tone: BadgeTone }

export interface MenuBadges {
  accounting: AreaBadge | null;
  sales: AreaBadge | null;
  /** By the menu link's `to`. */
  hints: Record<string, MenuHint>;
}

export const NO_BADGES: MenuBadges = { accounting: null, sales: null, hints: {} };

export const ROUTES = {
  journals: '/accounting/journals',
  tax: '/accounting/tax',
  vault: '/accounting/coffre',
  closing: '/accounting/period-closing',
  invoices: '/invoices',
  quotes: '/quotes',
} as const;

export interface AccountingWaiting {
  /** Draft entries; null when unknown. */
  drafts?: number | null;
  /** The fiscal calendar with statuses; null when unknown. */
  deadlines?: Deadline[] | null;
  /** Coffre documents à vérifier / non rattachés; null when unknown. */
  vault?: { toCheck: number; unlinked: number } | null;
  /** The month that ended and is still open (1-12); null when none or unknown. */
  monthToClose?: number | null;
  today: string;
}

/** The « Comptabilité » pill and the hints of its menu. */
export function accountingBadges(w: AccountingWaiting): { badge: AreaBadge | null; hints: Record<string, MenuHint> } {
  const hints: Record<string, MenuHint> = {};
  let count = 0;
  let late = 0;

  if (w.drafts) {
    count += w.drafts;
    hints[ROUTES.journals] = { text: `${plural(w.drafts, 'brouillon', 'brouillons')} à comptabiliser`, tone: 'wait' };
  }
  if (w.deadlines) {
    // Only deadlines late within LATE_WINDOW_DAYS count (red); older unmarked ones may well have been
    // declared without being marked in Billio, so they neither count nor turn the pill red
    const { late: recent, older } = lateSplit(w.deadlines, w.today);
    const waiting = toDeclare(w.deadlines).filter(d => !older.includes(d));
    count += waiting.length;
    late += recent.length;
    const hint = taxMenuHint(w.deadlines, w.today);
    if (hint) hints[ROUTES.tax] = { text: hint.text, tone: hint.late ? 'late' : 'wait' };
  }
  if (w.vault && (w.vault.toCheck || w.vault.unlinked)) {
    count += w.vault.toCheck + w.vault.unlinked;
    const parts = [
      w.vault.toCheck ? `${w.vault.toCheck}${NBSP}à vérifier` : '',
      w.vault.unlinked ? `${w.vault.unlinked}${NBSP}non ${w.vault.unlinked === 1 ? 'rattaché' : 'rattachés'}` : '',
    ].filter(Boolean);
    hints[ROUTES.vault] = { text: parts.join(' · '), tone: 'wait' };
  }
  if (w.monthToClose) {
    count += 1;
    hints[ROUTES.closing] = { text: `${MONTH_FR[w.monthToClose - 1]} à clôturer`, tone: 'wait' };
  }

  if (!count) return { badge: null, hints };
  return {
    badge: {
      count,
      tone: late ? 'late' : 'wait',
      label: `${plural(count, 'élément', 'éléments')} en attente${late ? `, dont ${late} en retard` : ''}`,
    },
    hints,
  };
}

export interface SalesWaiting {
  /** Late invoices and what is left to collect on them. */
  overdue: { count: number; amount: number };
  /** Quotes sent, still valid, with no answer. */
  quotesWaiting: number;
}

/** The « Facturation » pill (red: late invoices) and the hints of its menu. */
export function salesBadges(w: SalesWaiting): { badge: AreaBadge | null; hints: Record<string, MenuHint> } {
  const hints: Record<string, MenuHint> = {};
  if (w.overdue.count) {
    hints[ROUTES.invoices] = { text: `${w.overdue.count}${NBSP}en retard · ${fmt(Math.round(w.overdue.amount))}${NBSP}F${NBSP}CFA`, tone: 'late' };
  }
  if (w.quotesWaiting) hints[ROUTES.quotes] = { text: `${w.quotesWaiting}${NBSP}sans réponse`, tone: 'wait' };
  const badge: AreaBadge | null = w.overdue.count
    ? { count: w.overdue.count, tone: 'late', label: `${plural(w.overdue.count, 'facture', 'factures')} en retard` }
    : null;
  return { badge, hints };
}

/** The month just ended, if its fiscal period is still open: its number (1-12). */
export function monthToClose(periods: { year: number; month: number; status: 'open' | 'closed' }[], today: string): number | null {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const p = periods.find(x => x.year === prev.y && x.month === prev.m);
  return p && p.status === 'open' ? prev.m : null;
}
