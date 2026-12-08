// The fiscal calendar of the Fiscalité page (Burkina Faso, DGI) and what waits in
// it. Lot 4 (board « Comptabilité », Proposé): the deadlines « À déclarer » — late
// ones first, then those due within 45 days — come right under the figures, each
// with its computation (collectée − déductible) and « J-n »; the others are folded;
// those marked declared come after. Shared with the top bar's badge (menu-badges.ts),
// which builds the same calendar without amounts. Kept free of React.

import type { JournalEntry } from '@/lib/accounting-data';
import type { Regime } from '@/lib/tax-bf';
import { isOpeningEntry } from '@/lib/ledger';
import { daysOverdue } from '@/lib/invoice-status';
import { fmt } from '@/data';

const NBSP = ' ';

export const MONTH_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/** A deadline closer than this (in days) is « À déclarer »; further ones are folded. */
export const DUE_SOON_DAYS = 45;

/**
 * How long after its date an unmarked deadline still counts as « en retard » (red) in the figures
 * and the top bar. The « déclarée » marks are now shared by the organisation (table tax_declarations,
 * tax-declarations.ts), but an older unmarked deadline may still have been declared before Billio, or
 * before the marks were shared: it stays listed, but reads « non marquée », not red. Rule kept as
 * it was (introduced while the marks were kept per browser): a product decision to confirm.
 */
export const LATE_WINDOW_DAYS = 45;

// ─── Regime ──────────────────────────────────────────────────────────────────

export interface RegimeMeta {
  label:         string;
  canInvoiceTVA: boolean;
  declarations:  'monthly' | 'quarterly' | null;
  isColor:       string;
  isBg:          string;
}

/** The organisation's tax regime (orgSettings.taxRegime) and how the page shows it. */
export function orgRegimeToMeta(raw: string): { regime: Regime; meta: RegimeMeta } {
  switch (raw) {
    case 'RNI': return {
      regime: 'RNI',
      meta: { label: 'RNI', canInvoiceTVA: true, declarations: 'monthly', isColor: 'var(--brand)', isBg: 'var(--brand-tint)' },
    };
    case 'RSI': return {
      regime: 'RSI',
      meta: { label: 'RSI', canInvoiceTVA: false, declarations: 'quarterly', isColor: 'var(--status-partial)', isBg: 'var(--status-partial-tint)' },
    };
    case 'CME': return {
      regime: 'CME-declaratif',
      meta: { label: 'CME', canInvoiceTVA: false, declarations: null, isColor: '#5C4033', isBg: '#EFE6DF' },
    };
    case 'CSE': return {
      regime: 'CSE',
      meta: { label: 'CSE', canInvoiceTVA: false, declarations: null, isColor: 'var(--status-paid)', isBg: 'var(--status-paid-tint)' },
    };
    default: return {
      regime: 'RND',
      meta: { label: raw || 'RND', canInvoiceTVA: false, declarations: null, isColor: 'var(--color-text-secondary)', isBg: 'var(--color-background-secondary)' },
    };
  }
}

// ─── Sums over posted entries ────────────────────────────────────────────────

const postedLines = (entries: JournalEntry[]) => entries.filter(e => e.posted).flatMap(e => e.lines);

export function sumPostedCredit(entries: JournalEntry[], acct: string): number {
  return postedLines(entries).filter(l => l.acct === acct).reduce((s, l) => s + l.c, 0);
}
export function sumPostedDebit(entries: JournalEntry[], acct: string): number {
  return postedLines(entries).filter(l => l.acct === acct).reduce((s, l) => s + l.d, 0);
}
export function sumPostedDebitPrefix(entries: JournalEntry[], prefix: string): number {
  return postedLines(entries).filter(l => l.acct.startsWith(prefix)).reduce((s, l) => s + l.d, 0);
}
export function sumPostedCreditPrefix(entries: JournalEntry[], prefix: string): number {
  return postedLines(entries).filter(l => l.acct.startsWith(prefix)).reduce((s, l) => s + l.c, 0);
}

/** VAT withheld by clients (4449) in a month « YYYY-MM »: already paid to the DGI, so off that month's VAT due */
export function withheldIn(entries: JournalEntry[], prefix: string): number {
  return sumPostedDebit(entries.filter(e => e.date.startsWith(prefix) && !isOpeningEntry(e)), '4449');
}

export interface TaxLine {
  entryId: string;
  journal: string;
  label:   string;
  piece:   string;
  date:    string;
  htBase:  number;
  tvaAmount: number;
  tvaRate:   number;
  type: 'collected' | 'deductible';
}

/**
 * VAT lines, signed: a sale credits 443 and its credit note debits it back,
 * a purchase debits 445 and a supplier credit note credits it back. Only the
 * sales (VE) and purchases (AC) journals reverse the VAT: a debit on 443 in
 * another journal is the VAT settled with the DGI, not a lower VAT collected.
 */
export function buildTaxLines(entries: JournalEntry[]): TaxLine[] {
  const lines: TaxLine[] = [];
  const rate = 0.18;
  for (const e of entries) {
    // The opening entry carries last year's VAT balances, not this year's VAT
    if (!e.posted || isOpeningEntry(e)) continue;
    for (const l of e.lines) {
      const collected = l.acct === '443' ? l.c - (e.journal === 'VE' ? l.d : 0) : 0;
      const deductible = l.acct === '445' ? l.d - (e.journal === 'AC' ? l.c : 0) : 0;
      const amount = collected || deductible;
      if (!amount) continue;
      lines.push({
        entryId: e.id, journal: e.journal, label: e.label, piece: e.piece, date: e.date,
        htBase: Math.round(amount / rate),
        tvaAmount: amount,
        tvaRate: rate,
        type: collected ? 'collected' : 'deductible',
      });
    }
  }
  return lines.sort((a, b) => a.date < b.date ? -1 : 1);
}

/** One month's VAT: collectée (443), déductible (445), retenue par les clients (4449). */
export interface VatParts { collected: number; deductible: number; withheld: number }

/** The twelve months of year `y`, from its VAT lines and every entry (for 4449). */
export function monthlyVat(lines: TaxLine[], allEntries: JournalEntry[], y: number): VatParts[] {
  return Array.from({ length: 12 }, (_, i) => {
    const prefix = `${y}-${String(i + 1).padStart(2, '0')}`;
    const collected = lines.filter(l => l.type === 'collected' && l.date.startsWith(prefix)).reduce((s, l) => s + l.tvaAmount, 0);
    const deductible = lines.filter(l => l.type === 'deductible' && l.date.startsWith(prefix)).reduce((s, l) => s + l.tvaAmount, 0);
    return { collected, deductible, withheld: withheldIn(allEntries, prefix) };
  });
}

export const vatNet = (v: VatParts) => v.collected - v.deductible - v.withheld;

// ─── Deadlines ───────────────────────────────────────────────────────────────

export type DeadlineStatus = 'overdue' | 'pending' | 'upcoming' | 'declared';

export interface Deadline {
  /** Stable id, e.g. « tva-2026-11 »: what a « déclarée » mark is kept under. */
  key:      string;
  /** « TVA CA3 — novembre 2026 » */
  label:    string;
  /** For the menu: « TVA novembre ». */
  short:    string;
  date:     string;
  amount:   number;
  category: string;
  status:   DeadlineStatus;
  /** A monthly VAT return: its computation. */
  vat?:     VatParts;
}

/** A deadline marked declared, and when. */
export interface DeclaredMark { on: string; amount: number }
export type DeclaredMarks = Record<string, DeclaredMark>;

/** Whole days from `today` to `date` (negative when past). */
export function daysTo(date: string, today: string): number {
  const ms = Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z');
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : 0;
}

export function deadlineStatus(date: string, today: string, declared = false): DeadlineStatus {
  if (declared) return 'declared';
  if (date < today) return 'overdue';
  return daysTo(date, today) <= DUE_SOON_DAYS ? 'pending' : 'upcoming';
}

const iso = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

export interface CalendarInput {
  regime:        Regime;
  canInvoiceTVA: boolean;
  declarations:  'monthly' | 'quarterly' | null;
  /** VAT of each month of the year; zeros when unknown (the menu). */
  vat?:          VatParts[];
  /** IS estimated for the year (the acomptes are a quarter of it). */
  isEstimate?:   number;
}

const ZERO_VAT: VatParts = { collected: 0, deductible: 0, withheld: 0 };

/** The deadlines of exercise `Y` (some fall due early in Y + 1), before any status. */
export function deadlinesFor(Y: number, c: CalendarInput): Omit<Deadline, 'status'>[] {
  const isMonthly = c.declarations === 'monthly';
  const isQuarterly = c.declarations === 'quarterly';
  const isEst = c.isEstimate ?? 0;
  const dl = (key: string, label: string, short: string, date: string, amount: number, category: string, vat?: VatParts) =>
    ({ key, label, short, date, amount, category, ...(vat ? { vat } : {}) });
  const next = (i: number) => (i === 11 ? { y: Y + 1, m: 1 } : { y: Y, m: i + 2 });
  const mm = (i: number) => String(i + 1).padStart(2, '0');

  return [
    // ── Annual fixed (early year)
    dl(`tvm-${Y}`, `TVM — Taxe sur la Valeur Marginale ${Y}`, `TVM ${Y}`, iso(Y, 3, 31), 0, 'Annuelle'),
    ...(c.regime === 'CME-declaratif' ? [
      dl(`cme-${Y}`, `CME — Déclaration annuelle ${Y}`, `CME ${Y}`, iso(Y, 3, 31), 0, 'Annuelle'),
    ] : []),
    // ── 1ᵉʳ acompte IS (25 %) — juin
    ...(isMonthly || isQuarterly ? [
      dl(`is1-${Y}`, `1ᵉʳ acompte provisionnel IS (25 %) — juin ${Y}`, '1ᵉʳ acompte IS', iso(Y, 6, 15), Math.round(isEst * 0.25), 'Acomptes IS'),
    ] : []),
    // ── Monthly TVA CA3 (RNI only)
    ...(c.canInvoiceTVA && isMonthly ? Array.from({ length: 12 }, (_, i) => {
      const v = c.vat?.[i] ?? ZERO_VAT;
      const { y, m } = next(i);
      return dl(`tva-${Y}-${mm(i)}`, `TVA CA3 — ${MONTH_FR[i]} ${Y}`, `TVA ${MONTH_FR[i]}`, iso(y, m, 15), Math.max(0, vatNet(v)), 'Mensuelle TVA', v);
    }) : []),
    // ── IUTS + TPA monthly (RNI)
    ...(isMonthly ? Array.from({ length: 12 }, (_, i) => {
      const { y, m } = next(i);
      return dl(`iuts-${Y}-${mm(i)}`, `IUTS + TPA — ${MONTH_FR[i]} ${Y}`, `IUTS ${MONTH_FR[i]}`, iso(y, m, 15), 0, 'Mensuelle');
    }) : []),
    // ── IUTS + TPA quarterly (RSI)
    ...(!isMonthly && isQuarterly ? [
      dl(`iuts-${Y}-T1`, `IUTS + TPA — T1 ${Y} (jan–mar)`, `IUTS T1 ${Y}`, iso(Y, 4, 15), 0, 'Trimestrielle'),
      dl(`iuts-${Y}-T2`, `IUTS + TPA — T2 ${Y} (avr–jun)`, `IUTS T2 ${Y}`, iso(Y, 7, 15), 0, 'Trimestrielle'),
      dl(`iuts-${Y}-T3`, `IUTS + TPA — T3 ${Y} (jul–sep)`, `IUTS T3 ${Y}`, iso(Y, 10, 15), 0, 'Trimestrielle'),
      dl(`iuts-${Y}-T4`, `IUTS + TPA — T4 ${Y} (oct–déc)`, `IUTS T4 ${Y}`, iso(Y + 1, 1, 15), 0, 'Trimestrielle'),
    ] : []),
    // ── Annual fixed (later in year)
    dl(`licence-etr-${Y}`, `Droit de licence des Étrangers ${Y}`, `Licence des Étrangers ${Y}`, iso(Y, 10, 20), 0, 'Annuelle'),
    dl(`actions-${Y}`, `Taxe sur Actions ${Y}`, `Taxe sur Actions ${Y}`, iso(Y, 10, 20), 0, 'Annuelle'),
    dl(`licence-${Y}`, `Autres Droits de Licence ${Y}`, `Droits de Licence ${Y}`, iso(Y, 10, 30), 0, 'Annuelle'),
    dl(`is2-${Y}`, `2ᵉ acompte provisionnel IS (25 %) — nov. ${Y}`, '2ᵉ acompte IS', iso(Y, 11, 15), Math.round(isEst * 0.25), 'Acomptes IS'),
    dl(`patente-${Y}`, `Patente ${Y}`, `Patente ${Y}`, iso(Y, 12, 15), 0, 'Annuelle'),
    dl(`is3-${Y}`, `3ᵉ acompte provisionnel IS (25 %) — déc. ${Y}`, '3ᵉ acompte IS', iso(Y, 12, 15), Math.round(isEst * 0.25), 'Acomptes IS'),
    dl(`is-${Y}`, `IS / IBICA — Déclaration annuelle ${Y}`, `IS ${Y}`, iso(Y + 1, 2, 28), isEst, 'Annuelle IS'),
  ];
}

/**
 * This exercise's calendar: last exercise's deadlines still due this year (December
 * VAT, T4, annual IS…) and this exercise's, by date, each with its status.
 */
export function taxCalendar(opts: {
  year: number;
  today: string;
  current: CalendarInput;
  previous: CalendarInput;
  declared?: DeclaredMarks;
}): Deadline[] {
  const { year, today, declared = {} } = opts;
  const prev = deadlinesFor(year - 1, opts.previous).filter(d => d.date >= iso(year, 1, 1));
  return [...prev, ...deadlinesFor(year, opts.current)]
    .map(d => ({ ...d, status: deadlineStatus(d.date, today, !!declared[d.key]) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ─── What waits, and how it reads ────────────────────────────────────────────

/** Late first (oldest first), then due within 45 days (soonest first). */
export function toDeclare(deadlines: Deadline[]): Deadline[] {
  const byDate = (a: Deadline, b: Deadline) => a.date.localeCompare(b.date);
  return [
    ...deadlines.filter(d => d.status === 'overdue').sort(byDate),
    ...deadlines.filter(d => d.status === 'pending').sort(byDate),
  ];
}

/**
 * The overdue deadlines, split: `late` ones fell due within LATE_WINDOW_DAYS (red), `older` ones
 * before that and were never marked here (unknown: listed, not red). Oldest first.
 */
export function lateSplit(deadlines: Deadline[], today: string): { late: Deadline[]; older: Deadline[] } {
  const overdue = deadlines.filter(d => d.status === 'overdue').sort((a, b) => a.date.localeCompare(b.date));
  const recent = (d: Deadline) => daysTo(d.date, today) >= -LATE_WINDOW_DAYS;
  return { late: overdue.filter(recent), older: overdue.filter(d => !recent(d)) };
}

/** « 15/12 » */
export const ddmm = (isoDate: string) => `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;

/** « J-8 », « aujourd’hui », « retard 12 j ». */
export function dueCountdown(date: string, today: string): string {
  const d = daysTo(date, today);
  if (d > 0) return `J-${d}`;
  if (d === 0) return 'aujourd’hui';
  return `retard ${daysOverdue(date, today)}${NBSP}j`;
}

/** The grey line of a row: the VAT computation, or what kind of deadline it is. */
export function deadlineDetail(d: Pick<Deadline, 'vat' | 'category'>): string {
  if (!d.vat) return d.category;
  const parts = [`collectée ${fmt(d.vat.collected)}`, `déductible ${fmt(d.vat.deductible)}`];
  if (d.vat.withheld) parts.push(`retenue ${fmt(d.vat.withheld)}`);
  return parts.join(' − ');
}

/** The green line once marked: « TVA CA3 — octobre 2026 déclarée le 14/11 · 980 000 F CFA ». */
export function declaredText(d: Pick<Deadline, 'label' | 'amount'>, on: string): string {
  return `${d.label} déclarée le ${ddmm(on)} · ${fmt(d.amount)}${NBSP}F${NBSP}CFA`;
}

export function declaredSub(seconds: number): string {
  return `Passe dans «${NBSP}Déjà déclarées${NBSP}» dans ${seconds}${NBSP}s`;
}

/** The menu's hint for Fiscalité, or null when nothing waits. */
export function taxMenuHint(deadlines: Deadline[], today: string): { text: string; late: boolean } | null {
  // Older unmarked deadlines (see LATE_WINDOW_DAYS) are left out of the menu
  const { older } = lateSplit(deadlines, today);
  const list = toDeclare(deadlines).filter(d => !older.includes(d));
  if (!list.length) return null;
  const first = list[0];
  const more = list.length > 1 ? ` · +${list.length - 1}` : '';
  if (first.status === 'overdue') return { text: `${first.short} en retard${more}`, late: true };
  return { text: `${first.short} à déclarer · ${dueCountdown(first.date, today)}${more}`, late: false };
}
