// The figures of the Fiscalité page (lot 4, Common.dc.html « Carte chiffre avec contexte »):
// the same band as Journaux and Coffre (SummaryStrip), each figure with its grey « sur quoi »
// line and, when there is a month before to compare with, a change pill « +8 % vs nov. ».
// The figure is the exercise's; the pill sets this month (1st to today) against the same days
// of last month, as Journaux' « Mouvement total » does. Kept free of React.

import type { JournalEntry } from '@/lib/accounting-data';
import type { StripItem } from '@/components/DataTable';
import { fmtCompact } from '@/lib/accounting-data';
import { deltaPct, deltaPill } from '@/lib/compare';
import { isOpeningEntry } from '@/lib/ledger';
import { ddmm, type Deadline, type TaxLine } from '@/lib/tax-calendar';

const NBSP = ' ';
const MONTH_ABBR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const plural = (n: number, one: string, many: string) => `${n}${NBSP}${n === 1 ? one : many}`;

/** A dated amount (a VAT line, a payroll tax credit…). */
export interface Dated { date: string; amount: number }

export interface MonthOverMonth {
  /** This month, from the 1st to today. */
  month: number;
  /** Last month, the same days (1st to today's day). */
  previous: number;
  /** Last month's number (1-12). */
  prevMonth: number;
}

/** This month so far against the same days of last month (so an early-month figure isn't set against a whole month). */
export function monthOverMonth(rows: Dated[], today: string): MonthOverMonth {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const day = today.slice(8, 10);
  const pm = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const prefix = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}`;
  const sum = (list: Dated[]) => list.reduce((s, r) => s + r.amount, 0);
  return {
    month: sum(rows.filter(r => r.date.startsWith(prefix(y, m)) && r.date <= today)),
    previous: sum(rows.filter(r => r.date.startsWith(prefix(pm.y, pm.m)) && r.date.slice(8, 10) <= day)),
    prevMonth: pm.m,
  };
}

/** The pill « +8 % vs nov. », or none when last month had nothing (no history to compare with). */
export function monthPill(mom: MonthOverMonth, higherIsBetter = true): StripItem['delta'] {
  const pct = deltaPct(mom.month, mom.previous);
  if (pct === null) return undefined;
  const pill = deltaPill(pct, higherIsBetter);
  return { text: `${pill.text} vs ${MONTH_ABBR[mom.prevMonth - 1]}`, tone: pill.tone };
}

/** Posted lines of some accounts, as dated amounts (credits by default). */
export function postedAmounts(entries: JournalEntry[], accts: string[], side: 'c' | 'd' = 'c'): Dated[] {
  return entries
    .filter(e => e.posted && !isOpeningEntry(e))
    .flatMap(e => e.lines.filter(l => accts.includes(l.acct)).map(l => ({ date: e.date, amount: l[side] })))
    .filter(r => r.amount);
}

/** Revenue (credits of class 7), as dated amounts. */
export function revenueAmounts(entries: JournalEntry[]): Dated[] {
  return entries
    .filter(e => e.posted && !isOpeningEntry(e))
    .flatMap(e => e.lines.filter(l => l.acct.startsWith('7')).map(l => ({ date: e.date, amount: l.c - l.d })))
    .filter(r => r.amount);
}

export interface TaxStripInput {
  today: string;
  year: number;
  canInvoiceTVA: boolean;
  /** VAT lines of every exercise loaded (the pill of January looks at December). */
  taxLines: TaxLine[];
  /** VAT withheld by clients (4449 debits), dated. */
  withheld: Dated[];
  /** The exercise's totals. */
  collected: number;
  deductible: number;
  netDue: number;
  collectedCount: number;
  deductibleCount: number;
  /** Non-VAT regimes: revenue (class 7), dated, and the exercise's total. */
  revenue: Dated[];
  periodRevenue: number;
  isEstimate: number;
  taxableProfit: number;
  /** IUTS (4421), TPA (4423), Soutien patriotique (4422): credits, dated, and the exercise's totals. */
  payroll: Dated[];
  iuts: number;
  tpa: number;
  sp: number;
  /** Late deadlines (recent ones, see lateSplit), older unmarked ones, the next ones due. */
  late: Deadline[];
  olderUnmarked: Deadline[];
  pending: Deadline[];
  nextUpcoming?: Deadline;
}

/** The band of figures above the deadlines. */
export function taxStripItems(t: TaxStripInput): StripItem[] {
  const ofType = (type: TaxLine['type']) => t.taxLines.filter(l => l.type === type).map(l => ({ date: l.date, amount: l.tvaAmount }));
  const ex = `exercice ${t.year}`;
  const items: StripItem[] = [];

  if (t.canInvoiceTVA) {
    const collected = ofType('collected');
    const deductible = ofType('deductible');
    const net = [...collected, ...deductible.map(r => ({ ...r, amount: -r.amount })), ...t.withheld.map(r => ({ ...r, amount: -r.amount }))];
    items.push(
      {
        label: 'TVA collectée (443)', value: fmtCompact(t.collected), unit: 'F CFA',
        delta: monthPill(monthOverMonth(collected, t.today)),
        note: `${plural(t.collectedCount, 'écriture', 'écritures')} · ${ex}`,
      },
      {
        label: 'TVA déductible (445)', value: fmtCompact(t.deductible), unit: 'F CFA',
        delta: monthPill(monthOverMonth(deductible, t.today)),
        note: `${plural(t.deductibleCount, 'écriture', 'écritures')} · ${ex}`,
      },
      {
        label: t.netDue >= 0 ? 'TVA nette due (4441)' : 'Crédit de TVA', value: fmtCompact(Math.abs(t.netDue)), unit: 'F CFA',
        // More VAT to pay reads red
        delta: monthPill(monthOverMonth(net, t.today), false),
        note: t.netDue >= 0 ? `collectée − déductible − retenue · ${ex}` : `à reporter · ${ex}`,
      },
    );
  } else {
    items.push({
      label: 'CA HT (estimé)', value: fmtCompact(t.periodRevenue), unit: 'F CFA',
      delta: monthPill(monthOverMonth(t.revenue, t.today)),
      note: `crédits des comptes 7 · ${ex}`,
    });
  }

  items.push(
    {
      label: 'IS estimé (27,5 %)', value: fmtCompact(t.isEstimate), unit: 'F CFA',
      // A yearly estimate: no month before to set it against
      note: t.taxableProfit >= 0 ? `sur un bénéfice estimé de ${fmtCompact(t.taxableProfit)}${NBSP}F` : 'déficit : minimum forfaitaire',
    },
    {
      label: 'IUTS + TPA + SP', value: fmtCompact(t.iuts + t.tpa + t.sp), unit: 'F CFA',
      delta: monthPill(monthOverMonth(t.payroll, t.today), false),
      note: `IUTS ${fmtCompact(t.iuts)} · TPA ${fmtCompact(t.tpa)}${t.sp > 0 ? ` · SP ${fmtCompact(t.sp)}` : ''}`,
    },
  );

  const older = t.olderUnmarked.length
    ? ` · ${plural(t.olderUnmarked.length, 'ancienne non marquée', 'anciennes non marquées')}`
    : '';
  if (t.late.length) {
    items.push({
      label: 'Échéances en retard', value: t.late.length, unit: t.late.length === 1 ? 'déclaration' : 'déclarations',
      note: `risque de pénalité 25${NBSP}% à 200${NBSP}%${older}`, tone: 'late',
    });
  } else if (t.pending.length) {
    const next = t.pending[0];
    items.push({
      label: 'Prochaine échéance', value: ddmm(next.date), note: `${next.label}${older}`,
    });
  } else {
    items.push({
      label: 'Situation fiscale', value: 'À jour',
      note: t.olderUnmarked.length
        ? plural(t.olderUnmarked.length, 'ancienne échéance non marquée', 'anciennes échéances non marquées')
        : t.nextUpcoming ? `prochaine le ${ddmm(t.nextUpcoming.date)} · ${t.nextUpcoming.label}` : 'aucune échéance imminente',
      tone: t.olderUnmarked.length ? undefined : 'good',
    });
  }
  return items;
}
