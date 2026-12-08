// The words of the dashboard (lot 2): the hero figure and its comparison with
// the same date one year before, the three small cards with their pill and grey
// line, the assistant's comment (built from the data, no LLM), and « Ça vous
// attend », what waits for the user sorted by urgency.

import type { Invoice, Quote } from '@/lib/schemas';
import type { IncomingPayment } from '@/lib/api/incoming-payments';
import { deltaPct, deltaPill, type DeltaPill } from '@/lib/compare';
import { isSettleable } from '@/lib/online-payments';
import type { ChaseItem, Period, PeriodFigures } from '@/lib/dashboard-periods';
import { fmt } from '@/data';

const NBSP = '\u00a0';
const MINUS = '\u2212';
const MONTH_NAMES = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MONTH_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

const parts = (day: string) => day.split('-').map(Number) as [number, number, number];

/** A short amount: « 0,4 M », « 1,25 M », « 12 M », or « 45 000 F » under 100 000. */
export function money(n: number): string {
  const a = Math.abs(n);
  if (a < 100_000) return `${fmt(Math.round(n))}${NBSP}F`;
  const digits = a >= 10_000_000 ? 1 : 2;
  return `${(n / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: digits })}${NBSP}M`;
}

/** « +0,4 M », « −25 000 F ». */
export const signedMoney = (n: number) => `${n > 0 ? '+' : n < 0 ? MINUS : ''}${money(Math.abs(n))}`;

/** « 7 nov. », with the year when it isn't the current one: « 7 déc. 2025 ». */
export function shortDay(day: string, today: string): string {
  const [y, m, d] = parts(day);
  return `${d}${NBSP}${MONTH_SHORT[m - 1]}${y !== parts(today)[0] ? `${NBSP}${y}` : ''}`;
}

/** What the period is called after « Encaissé » or « Facturé »: « en décembre », « ce trimestre », « en 2026 ». */
export function periodWords(period: Period, today: string): string {
  const [y, m] = parts(today);
  return period === 'month' ? `en ${MONTH_NAMES[m - 1]}` : period === 'quarter' ? 'ce trimestre' : `en ${y}`;
}

/** The same period one year before: « décembre 2025 », « T4 2025 », « 2025 ». */
export function periodYearBefore(period: Period, today: string): string {
  const [y, m] = parts(today);
  return period === 'month' ? `${MONTH_NAMES[m - 1]} ${y - 1}` : period === 'quarter' ? `T${Math.floor((m - 1) / 3) + 1}${NBSP}${y - 1}` : String(y - 1);
}

export interface Comparison {
  /** The bold part: « +0,4 M sur décembre 2025 ». */
  lead: string;
  /** The rest: « à la même date ». */
  rest: string;
}

/** Cash collected against the same dates one year before. */
export function cashComparison(f: Pick<PeriodFigures, 'collected' | 'collectedYearBefore'>, period: Period, today: string): Comparison {
  const then = periodYearBefore(period, today);
  if (f.collectedYearBefore === 0) return { lead: `Rien encaissé en ${then}`, rest: 'à la même date' };
  const diff = f.collected - f.collectedYearBefore;
  if (diff === 0) return { lead: `Autant qu’en ${then}`, rest: 'à la même date' };
  return { lead: `${signedMoney(diff)} sur ${then}`, rest: 'à la même date' };
}

export interface CommentPayment { client: string; amount: number; date: string }

/**
 * The assistant's comment under the chart: the comparison, then where the cash
 * came from (the largest payment of the period) and the client late for the
 * longest. Parts without data are left out.
 */
export function assistantComment(
  f: Pick<PeriodFigures, 'collected' | 'collectedYearBefore'>, period: Period, today: string,
  opts: { biggest?: CommentPayment | null; oldestLate?: { client: string; daysLate: number } | null },
): { lead: string; rest: string } {
  const c = cashComparison(f, period, today);
  const sentences: string[] = [`${c.rest}.`];
  const b = opts.biggest;
  if (b) {
    const [by, bm, bd] = parts(b.date);
    const [ty, tm] = parts(today);
    const day = by === ty && bm === tm ? `le ${bd}` : `le ${shortDay(b.date, today)}`;
    const ahead = f.collectedYearBefore > 0 && f.collected > f.collectedYearBefore;
    sentences.push(ahead
      ? `L’avance vient surtout de ${b.client} (${money(b.amount)} encaissés ${day}).`
      : `Le plus gros encaissement vient de ${b.client} (${money(b.amount)} ${day}).`);
  }
  const late = opts.oldestLate;
  if (late && late.daysLate > 0) sentences.push(`${late.client} reste en retard de ${late.daysLate}${NBSP}j.`);
  return { lead: c.lead, rest: sentences.join(' ') };
}

/** The largest completed payment within the dates. */
export function biggestPayment<P extends { amount: number; date: string; status: string }>(payments: P[], range: { start: string; end: string }): P | null {
  let best: P | null = null;
  for (const p of payments) {
    if (p.status !== 'completed' || p.date < range.start || p.date > range.end) continue;
    if (!best || p.amount > best.amount) best = p;
  }
  return best;
}

export interface FigureCard {
  label: string;
  value: string;
  unit?: string;
  pill?: DeltaPill;
  /** The grey « sur quoi » line, one line. */
  note: string;
}

/** A card's figure, before « F CFA »: « 4,8 M », or « 45 000 » under 100 000. */
const cardValue = (n: number) => (Math.abs(n) < 100_000 ? fmt(Math.round(n)) : money(n));

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Facturé, Reste à encaisser and Délai de paiement, each with its pill and grey line. */
export function figureCards(f: PeriodFigures, period: Period, today: string): FigureCard[] {
  const since = shortDay(f.ranges.previous.end, today);
  const pct = deltaPct(f.invoiced, f.previous.invoiced);
  const invoiced: FigureCard = {
    label: `Facturé ${periodWords(period, today)}`,
    value: cardValue(f.invoiced),
    unit: `F${NBSP}CFA`,
    pill: pct === null ? undefined : deltaPill(pct),
    note: pct === null ? `rien au ${since} pour comparer` : `vs ${since}`,
  };
  const outstanding: FigureCard = {
    label: 'Reste à encaisser',
    value: cardValue(f.outstanding),
    unit: `F${NBSP}CFA`,
    pill: f.overdueCount ? { text: `${f.overdueCount} en retard`, tone: 'late' } : { text: 'à jour', tone: 'good' },
    note: f.overdueCount ? `dont ${money(f.overdueAmount)} en retard` : 'aucune facture en retard',
  };
  const avg = f.avgDaysToPay, prev = f.previous.avgDaysToPay;
  let delayPill: DeltaPill | undefined;
  if (avg !== null && prev !== null) {
    const d = Math.round(avg - prev);
    delayPill = d === 0 ? { text: 'stable', tone: undefined } : { text: `${d > 0 ? '+' : MINUS}${Math.abs(d)}${NBSP}j`, tone: d < 0 ? 'good' : 'late' };
  }
  const delay: FigureCard = {
    label: 'Délai de paiement',
    value: avg === null ? '—' : Math.round(avg).toLocaleString('fr-FR'),
    unit: avg === null ? undefined : 'jours',
    pill: delayPill,
    note: f.settledCount ? `sur ${plural(f.settledCount, 'facture soldée', 'factures soldées')}` : 'aucune facture soldée',
  };
  return [invoiced, outstanding, delay];
}

// ---------------------------------------------------------------------------
// « Ça vous attend »

export type WaitKind = 'remind' | 'reconcile' | 'drafts' | 'quote';

export interface WaitItem {
  key: string;
  kind: WaitKind;
  /** The coloured chip on the left. */
  tag: string;
  title: string;
  sub: string;
  /** The invoice to remind, or the one draft to open. */
  invoiceId?: string;
  quoteId?: string;
  /** « Rapprocher » one payment received online: its row, and its amount. */
  incomingId?: string;
  amount?: number;
  /** It can be settled in place (else « Rapprocher » opens the Paiements page). */
  settleable?: boolean;
}

/** Up to this many payments to check are one line each (« Rapprocher » in place); more are one line to Paiements. */
export const RECONCILE_LINES_MAX = 3;

/** How many days a quote has left: 0 today, null when it already expired or is too far. */
export function quoteDaysLeft(valid: string, today: string, within = 7): number | null {
  const d = Math.round((Date.parse(valid + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000);
  return Number.isFinite(d) && d >= 0 && d <= within ? d : null;
}

const expiresIn = (d: number) => d === 0 ? 'expire aujourd’hui' : d === 1 ? 'expire demain' : `expire dans ${d}${NBSP}j`;

/** Up to two names, then « +N ». */
function names(list: string[]): string {
  const u = [...new Set(list)];
  return u.length <= 2 ? u.join(' · ') : `${u.slice(0, 2).join(' · ')} +${u.length - 2}`;
}

export interface WaitInput {
  chase: ChaseItem[];
  incoming: Pick<IncomingPayment, 'id' | 'invoiceId' | 'amount' | 'status' | 'receivedAt' | 'source' | 'externalRef' | 'payoutStatus'>[];
  invoices: Pick<Invoice, 'id' | 'client' | 'amount' | 'status' | 'number'>[];
  quotes: Pick<Quote, 'id' | 'client' | 'amount' | 'status' | 'valid'>[];
  today: string;
  clientName: (code: string) => string;
  invoiceRef: (invoiceId: string) => string | null;
}

/**
 * What waits, most urgent first: late invoices to remind (longest late first),
 * online payments to check (one line each, up to RECONCILE_LINES_MAX, else one
 * line to Paiements, where « Reçus en ligne » settles them; those tied to an
 * invoice the user can't see are left out), drafts ready to send (one line), quotes expiring within 7 days.
 */
export function waitingItems({ chase, incoming, invoices, quotes, today, clientName, invoiceRef }: WaitInput): WaitItem[] {
  const out: WaitItem[] = [];
  for (const c of chase) {
    out.push({
      key: `remind-${c.invoice.id}`, kind: 'remind', tag: 'Relancer', invoiceId: c.invoice.id,
      title: `${invoiceRef(c.invoice.id) ?? c.invoice.id} · ${clientName(c.invoice.client)}`,
      sub: `${money(c.balance)} · ${c.daysLate > 0 ? `en retard de ${c.daysLate}${NBSP}j` : 'en retard'}`,
    });
  }

  // A payment Paygate tied to an invoice this user can't see is a colleague's to check (members see their own
  // records only, and settle_incoming_payment refuses it to them): it isn't theirs to wait on
  const toCheck = incoming.filter(p => p.status === 'to_check' && !(p.invoiceId && invoiceRef(p.invoiceId) === null));
  if (toCheck.length <= RECONCILE_LINES_MAX) {
    for (const p of toCheck) {
      const ref = p.invoiceId ? invoiceRef(p.invoiceId) : null;
      out.push({
        key: `reconcile-${p.id}`, kind: 'reconcile', tag: 'Rapprocher',
        incomingId: p.id, amount: p.amount, settleable: isSettleable(p),
        title: `${money(p.amount)} reçu en ligne`,
        sub: `${ref ?? 'facture à trouver'} · ${shortDay(p.receivedAt.slice(0, 10), today)}`,
      });
    }
  } else {
    out.push({
      key: 'reconcile', kind: 'reconcile', tag: 'Rapprocher',
      title: `${toCheck.length} paiements en ligne`,
      sub: `à vérifier · ${money(toCheck.reduce((s, p) => s + p.amount, 0))}`,
    });
  }

  const drafts = invoices.filter(i => i.status === 'draft' && i.amount > 0);
  if (drafts.length) {
    const total = drafts.reduce((s, i) => s + i.amount, 0);
    out.push({
      key: 'drafts', kind: 'drafts', tag: 'Envoyer', invoiceId: drafts.length === 1 ? drafts[0].id : undefined,
      title: drafts.length === 1 ? '1 brouillon prêt' : `${drafts.length} brouillons prêts`,
      sub: `${names(drafts.map(d => clientName(d.client)))} · ${money(total)}`,
    });
  }

  const expiring = quotes
    .filter(q => q.status === 'sent')
    .map(q => ({ q, left: quoteDaysLeft(q.valid, today) }))
    .filter((x): x is { q: typeof x.q; left: number } => x.left !== null)
    .sort((a, b) => a.left - b.left);
  for (const { q, left } of expiring) {
    out.push({
      key: `quote-${q.id}`, kind: 'quote', tag: 'Devis', quoteId: q.id,
      title: `${q.id} · ${clientName(q.client)}`,
      sub: `${expiresIn(left)} · ${money(q.amount)}`,
    });
  }
  return out;
}
