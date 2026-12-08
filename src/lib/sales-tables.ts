// What the Factures, Devis and Paiements tables of the ERP look (PRO-165)
// show: each row's status and the figures above each table. Kept free of
// React so it can be tested.

import type { CreditNote, Invoice, Payment, PayMethod, Quote } from '@/lib/schemas';
import { daysOverdue, invoiceBalance, todayISO } from '@/lib/invoice-status';
import { deltaPct, deltaPill } from '@/lib/compare';
import { periodRanges, type Range } from '@/lib/dashboard-periods';
import { fmt, fmtCompact, fmtDate } from '@/data';
import type { StripItem } from '@/components/DataTable';

/** Colour of a status pill (see .dt-status in index.css). */
export type StatusTone = 'late' | 'paid' | 'wait' | 'partial' | 'draft' | 'muted';

export interface RowStatus { label: string; tone: StatusTone }

/** An invoice with what is left to collect on it. */
export interface InvoiceRow extends Invoice {
  paid: number;
  /** Amount still due (0 for drafts: nothing is owed until it is issued). */
  balance: number;
}

export function invoiceRows(
  invoices: Invoice[],
  payments: Payment[],
  creditNotes: Pick<CreditNote, 'invoiceId' | 'amount'>[],
): InvoiceRow[] {
  return invoices.map(inv => {
    if (inv.status === 'draft') return { ...inv, paid: 0, balance: 0 };
    const b = invoiceBalance(inv, payments, creditNotes);
    // Received counts at most the invoice's amount (an overpayment isn't income
    // on this invoice), and a paid invoice owes nothing even if its payments
    // were recorded elsewhere
    return { ...inv, paid: Math.min(b.paid, inv.amount), balance: inv.status === 'paid' ? 0 : b.balance };
  });
}

/** A row of the Factures table: an invoice, or a credit note on one (PRO-168). */
export type DocRow = (InvoiceRow & { kind: 'invoice' }) | {
  kind: 'credit';
  /** Unique among the rows: credit note ids live apart from invoice ids */
  key: string;
  creditNote: CreditNote;
  /** The invoice it credits, when it is in the list */
  origin?: Invoice;
  client: string;
  issued: string;
  ownerId?: string;
  ownerName?: string;
};

/**
 * Invoices and credit notes in one list. Each credit note sits just above the
 * invoice it credits (newest first); one whose invoice isn't listed goes last.
 * Drafts of either show too.
 */
export function docRows(invoiceRows: InvoiceRow[], credits: CreditNote[], invoices: Invoice[]): DocRow[] {
  const byId = new Map(invoices.map(i => [i.id, i]));
  const byInvoice = new Map<string, DocRow[]>();
  for (const cn of [...credits].sort((a, b) => b.issued.localeCompare(a.issued))) {
    const origin = byId.get(cn.invoiceId);
    const row: DocRow = { kind: 'credit', key: `cn:${cn.id}`, creditNote: cn, origin, client: cn.client, issued: cn.issued, ownerId: origin?.ownerId, ownerName: origin?.ownerName };
    byInvoice.set(cn.invoiceId, [...(byInvoice.get(cn.invoiceId) ?? []), row]);
  }
  const out: DocRow[] = [];
  for (const r of invoiceRows) {
    out.push(...(byInvoice.get(r.id) ?? []), { ...r, kind: 'invoice' });
    byInvoice.delete(r.id);
  }
  for (const rest of byInvoice.values()) out.push(...rest);
  return out;
}

/**
 * The status shown for an invoice. Expects the display status already applied
 * (an issued invoice past its due date is 'overdue', see invoice-status.ts).
 * Two more show than are stored: partly paid, and due today.
 */
export function invoiceRowStatus(row: Pick<InvoiceRow, 'status' | 'due' | 'paid' | 'balance'>, today: string = todayISO()): RowStatus {
  switch (row.status) {
    case 'draft':   return { label: 'Brouillon', tone: 'draft' };
    case 'paid':    return { label: 'Payée', tone: 'paid' };
    // Nothing left to pay (paid off, or credited): settled, not late
    case 'overdue': if (row.balance <= 0) return { label: 'Payée', tone: 'paid' };
      return row.paid > 0 && row.balance > 0
      ? { label: 'Partiellement payée · en retard', tone: 'late' }
      : { label: 'En retard', tone: 'late' };
    case 'pending':
      if (row.paid > 0 && row.balance > 0) return { label: 'Partiellement payée', tone: 'partial' };
      if (row.due === today) return { label: 'Échéance aujourd’hui', tone: 'partial' };
      // Amber, as « Partielle / en attente » on the StatusColors board
      return { label: 'En attente', tone: 'partial' };
  }
}

export interface Figure { amount: number; count: number }

export interface InvoiceFigures {
  /** Issued invoices (drafts left out). */
  invoiced: Figure;
  /** Still due on invoices that aren't late yet. */
  waiting: Figure;
  /** Still due on late invoices. */
  late: Figure;
  /** Received on issued invoices. */
  collected: Figure;
}

export function invoiceFigures(rows: InvoiceRow[]): InvoiceFigures {
  const issued = rows.filter(r => r.status !== 'draft');
  const sum = (list: InvoiceRow[], f: (r: InvoiceRow) => number): Figure =>
    ({ amount: list.reduce((s, r) => s + f(r), 0), count: list.length });
  const open = issued.filter(r => r.balance > 0);
  return {
    invoiced:  sum(issued, r => r.amount),
    waiting:   sum(open.filter(r => r.status === 'pending'), r => r.balance),
    late:      sum(open.filter(r => r.status === 'overdue'), r => r.balance),
    // A paid invoice counts in full, whether or not its payments are in Billio
    collected: sum(issued.filter(r => r.status === 'paid' || r.paid > 0), r => r.status === 'paid' ? r.amount : r.paid),
  };
}

export const QUOTE_STATUS: Record<Quote['status'], RowStatus> = {
  draft:    { label: 'Brouillon', tone: 'draft' },
  sent:     { label: 'Envoyé',    tone: 'wait' },
  accepted: { label: 'Accepté',   tone: 'paid' },
  declined: { label: 'Refusé',    tone: 'late' },
  expired:  { label: 'Expiré',    tone: 'muted' },
  invoiced: { label: 'Facturé',   tone: 'paid' },
};

export const PAY_METHOD_LABEL: Record<PayMethod, string> = {
  momo: 'Mobile Money', wire: 'Virement', cash: 'Espèces', cheque: 'Chèque', pispi: 'PI-SPI',
};

// ── Rapprochement (PRO-175) ─────────────────────────────────────────────────────

/** Where a payment stands against the statement: only a completed payment is matched or not. */
export function reconcileStatus(p: Pick<Payment, 'status' | 'reconciledAt'>): 'none' | 'to_match' | 'matched' {
  if (p.status !== 'completed') return 'none';
  return p.reconciledAt ? 'matched' : 'to_match';
}
export const RECONCILE_STATUS: Record<'to_match' | 'matched', RowStatus> = {
  to_match: { label: 'À rapprocher', tone: 'wait' },
  matched:  { label: 'Rapproché',    tone: 'paid' },
};

export const PAYMENT_STATUS: Record<Payment['status'], RowStatus> = {
  completed: { label: 'Effectué',   tone: 'paid' },
  pending:   { label: 'En attente', tone: 'wait' },
  failed:    { label: 'Échoué',     tone: 'late' },
};

/**
 * The page an old Facturation link (/invoices?tab=…) now lives at, in the
 * ERP look, or null when it is the invoices page itself.
 */
export function salesTabRedirect(tab: string | null): '/quotes' | '/payments' | null {
  return tab === 'quotes' ? '/quotes' : tab === 'payments' ? '/payments' : null;
}

// ── « Responsable » (PRO-172) ────────────────────────────────────────────────

interface Owned { ownerId?: string; ownerName?: string }

/** Who a record belongs to, for filtering: the member, or the name a departed member left. */
export function ownerKey(r: Owned): string {
  return r.ownerId ? `id:${r.ownerId}` : r.ownerName ? `name:${r.ownerName}` : 'none';
}

/** The owners present in `rows`, by name, with « Sans responsable » last if any. */
export function ownerOptions(rows: Owned[]): { key: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const r of rows) {
    const k = ownerKey(r);
    if (!seen.has(k)) seen.set(k, r.ownerName ?? 'Sans responsable');
  }
  return [...seen].map(([key, label]) => ({ key, label }))
    .sort((a, b) => (a.key === 'none' ? 1 : b.key === 'none' ? -1 : a.label.localeCompare(b.label, 'fr')));
}

// ── « Saisi par » (PRO-173) ──────────────────────────────────────────────────

/** Who recorded a payment, as shown: online payments come from Paygate (PI-SPI). */
export function paymentAuthor(p: Pick<Payment, 'source' | 'createdByName'>): string {
  return p.source === 'online' ? 'En ligne' : p.createdByName ?? 'Inconnu';
}

/** The authors present, by name; « En ligne » and « Inconnu » last. */
export function paymentAuthorOptions(payments: Pick<Payment, 'source' | 'createdByName'>[]): { key: string; label: string }[] {
  const names = [...new Set(payments.map(paymentAuthor))];
  const rank = (n: string) => (n === 'En ligne' ? 1 : n === 'Inconnu' ? 2 : 0);
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'fr')).map(n => ({ key: n, label: n }));
}

/**
 * Whether an issued invoice is booked (PRO-174): its sales entry is posted. Null for a draft or a
 * credit note (nothing of its own to show), and while the entries are not read yet.
 */
export function bookingStatus(r: DocRow, booked: Set<string> | null): RowStatus | null {
  if (!booked || r.kind !== 'invoice' || r.status === 'draft') return null;
  return booked.has(r.id) ? { label: 'Comptabilisée', tone: 'paid' } : { label: 'À comptabiliser', tone: 'wait' };
}

// ── Factures, l'urgent en haut (lot 2) ───────────────────────────────────────

const NBSP = ' ';
const MONTH_NAMES = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/** « 4,3 M », the unit kept on the number's line. */
const compact = (n: number) => fmtCompact(n).replace(' M', `${NBSP}M`);
const plural = (n: number, one: string, many: string) => `${n}${NBSP}${n === 1 ? one : many}`;

/** An unpaid invoice due within this many days is « À échéance ». */
export const SOON_DAYS = 7;

/** Where a row of the Factures table stands, most urgent first. */
export type Urgency = 'late' | 'soon' | 'waiting' | 'draft' | 'done';

/** Signed whole days from `today` to `due` (negative once past). */
export function daysUntil(due: string, today: string = todayISO()): number {
  const ms = Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z');
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : 0;
}

export function docUrgency(r: DocRow, today: string = todayISO()): Urgency {
  if (r.kind === 'credit') return r.creditNote.status === 'draft' ? 'draft' : 'done';
  if (r.status === 'draft') return 'draft';
  if (r.status === 'paid' || r.balance <= 0) return 'done';
  if (r.status === 'overdue') return 'late';
  return daysUntil(r.due, today) <= SOON_DAYS ? 'soon' : 'waiting';
}

/**
 * The rows in the order the groups list them: late ones oldest due first, then
 * those due soon (soonest first), the rest as they came (credit notes stay just
 * above their invoice).
 */
export function urgencyOrder(rows: DocRow[], today: string = todayISO()): DocRow[] {
  const byDue = (a: DocRow, b: DocRow) => (a.kind === 'invoice' && b.kind === 'invoice' ? a.due.localeCompare(b.due) : 0);
  const late: DocRow[] = [], soon: DocRow[] = [], rest: DocRow[] = [];
  for (const r of rows) {
    const u = docUrgency(r, today);
    (u === 'late' ? late : u === 'soon' ? soon : rest).push(r);
  }
  return [...late.sort(byDue), ...soon.sort(byDue), ...rest];
}

/** The grey line under an open invoice's due date: « il y a 12 j », « dans 4 j », « aujourd’hui ». */
export function dueHint(due: string, today: string = todayISO()): { text: string; late: boolean } {
  const d = daysUntil(due, today);
  if (d === 0) return { text: 'aujourd’hui', late: false };
  return d < 0 ? { text: `il y a ${-d}${NBSP}j`, late: true } : { text: `dans ${d}${NBSP}j`, late: false };
}

/** « sur 1 200 000 · 62 % payé » for a partly paid invoice (never 0 % nor 100 %), else null. */
export function paidShareLabel(r: Pick<InvoiceRow, 'amount' | 'paid' | 'balance'>): string | null {
  if (!(r.paid > 0) || !(r.balance > 0) || !(r.amount > 0)) return null;
  const pct = Math.min(99, Math.max(1, Math.round((r.paid / r.amount) * 100)));
  return `sur ${fmt(r.amount)} · ${pct}${NBSP}% payé`;
}

/** The status pill of the Factures list: partly paid shows in « Reste dû », so a late one just reads « En retard ». */
export function invoiceListStatus(row: Pick<InvoiceRow, 'status' | 'due' | 'paid' | 'balance'>, today: string = todayISO()): RowStatus {
  return row.status === 'overdue' && row.balance > 0 ? { label: 'En retard', tone: 'late' } : invoiceRowStatus(row, today);
}

/** A group header's context: « 3 factures · 1 450 000 F CFA », « 5 factures », « 22 factures · 2 avoirs ». */
export function urgencySummary(key: Urgency, rows: DocRow[]): string {
  const inv = rows.filter((r): r is InvoiceRow & { kind: 'invoice' } => r.kind === 'invoice');
  const credits = rows.length - inv.length;
  if (key === 'late' || key === 'soon') {
    const due = inv.reduce((s, r) => s + r.balance, 0);
    return `${plural(inv.length, 'facture', 'factures')} · ${fmt(due)}${NBSP}F${NBSP}CFA`;
  }
  if (key === 'draft') return plural(rows.length, 'brouillon', 'brouillons');
  const parts = [inv.length ? plural(inv.length, 'facture', 'factures') : null, credits ? plural(credits, 'avoir', 'avoirs') : null];
  return parts.filter(Boolean).join(' · ');
}

export interface InvoiceMonthFigures {
  /** The month before, by name, e.g. « novembre ». */
  previousMonth: string;
  /** Issued this month to date, and on the same days of last month. */
  invoiced: { amount: number; count: number; previous: number; changePct: number | null };
  /** Completed payments received this month to date, and on the same days of last month. */
  collected: { amount: number; previous: number; changePct: number | null; sharePct: number | null };
  /** Still due on open invoices that aren't late; part of it due within SOON_DAYS. */
  toCollect: { amount: number; count: number; soon: number };
  /** Still due on late invoices; the one late the longest. */
  late: { amount: number; count: number; oldest: { days: number; client: string } | null };
}

/** The four figures above the Factures list: this month against the same date last month (periodRanges). */
export function invoiceMonthFigures(rows: InvoiceRow[], payments: Payment[], today: string = todayISO()): InvoiceMonthFigures {
  const { current, previous } = periodRanges('month', today);
  const within = (day: string, r: Range) => day >= r.start && day <= r.end;
  const issued = rows.filter(r => r.status !== 'draft');
  const sumIssued = (r: Range) => issued.filter(i => within(i.issued, r));
  const now = sumIssued(current), before = sumIssued(previous);
  const invoicedAmt = now.reduce((s, i) => s + i.amount, 0);
  const prevInvoiced = before.reduce((s, i) => s + i.amount, 0);
  const done = payments.filter(p => p.status === 'completed');
  const collectedIn = (r: Range) => done.filter(p => within(p.date, r)).reduce((s, p) => s + p.amount, 0);
  const collected = collectedIn(current), prevCollected = collectedIn(previous);
  const open = issued.filter(r => r.balance > 0);
  const waiting = open.filter(r => r.status === 'pending');
  const late = open.filter(r => r.status === 'overdue');
  const oldest = late.reduce<InvoiceRow | null>((o, r) => (!o || r.due < o.due ? r : o), null);
  return {
    previousMonth: MONTH_NAMES[Number(previous.start.slice(5, 7)) - 1],
    invoiced: { amount: invoicedAmt, count: now.length, previous: prevInvoiced, changePct: deltaPct(invoicedAmt, prevInvoiced) },
    collected: {
      amount: collected, previous: prevCollected, changePct: deltaPct(collected, prevCollected),
      // No share above 100 % (payments on older invoices): it reads as wrong, as on the dashboard
      sharePct: invoicedAmt > 0 && collected <= invoicedAmt ? Math.round((collected / invoicedAmt) * 100) : null,
    },
    // All that is still due, late included (it matches the footer's « Reste dû »); `soon` over the not yet due
    toCollect: {
      amount: open.reduce((s, r) => s + r.balance, 0),
      count: open.length,
      soon: waiting.filter(r => daysUntil(r.due, today) <= SOON_DAYS).reduce((s, r) => s + r.balance, 0),
    },
    late: {
      amount: late.reduce((s, r) => s + r.balance, 0),
      count: late.length,
      oldest: oldest && { days: daysOverdue(oldest.due, today), client: oldest.client },
    },
  };
}

/** The strip's cards, each with its pill and one grey line. `clientName` turns a client id into its name. */
export function invoiceStripItems(f: InvoiceMonthFigures, clientName: (id: string) => string): StripItem[] {
  const pill = (pct: number | null) => (pct === null ? undefined : deltaPill(pct));
  const m = f.previousMonth;
  return [
    {
      label: 'Facturé ce mois', value: compact(f.invoiced.amount), unit: 'F CFA',
      delta: pill(f.invoiced.changePct),
      note: `${f.invoiced.previous > 0 ? `vs ${compact(f.invoiced.previous)} en ${m}` : `rien en ${m}`} · ${plural(f.invoiced.count, 'facture', 'factures')}`,
    },
    {
      label: 'Encaissé ce mois', value: compact(f.collected.amount), unit: 'F CFA',
      delta: pill(f.collected.changePct),
      note: [f.collected.previous > 0 ? `vs ${m}` : `rien en ${m}`, f.collected.sharePct === null ? null : `${f.collected.sharePct}${NBSP}% du facturé`].filter(Boolean).join(' · '),
    },
    {
      label: 'À encaisser', value: compact(f.toCollect.amount), unit: 'F CFA',
      note: f.toCollect.count === 0 ? 'Rien en attente' : `${plural(f.toCollect.count, 'facture', 'factures')} · ${compact(f.toCollect.soon)} sous ${SOON_DAYS}${NBSP}j`,
    },
    {
      label: 'En retard', value: compact(f.late.amount), unit: 'F CFA',
      delta: f.late.count > 0 ? { text: plural(f.late.count, 'facture', 'factures'), tone: 'late' } : undefined,
      note: f.late.oldest ? `la plus ancienne : ${f.late.oldest.days}${NBSP}j (${clientName(f.late.oldest.client)})` : 'Aucune facture en retard',
    },
  ];
}

// ── Devis, la réponse du client en un clic (lot 3) ───────────────────────────
// Nothing marks a quote expired on its own: a sent quote past its « valide
// jusqu’au » date reads as expired (« Expiré », in « Terminés ») while it stays
// 'sent' in the database, so the client's late answer can still be recorded.

/** A sent quote is « urgent » (red) when it expires within this many days. */
export const QUOTE_URGENT_DAYS = 3;

/** Where a row of the Devis table stands, most urgent first. */
export type QuoteUrgency = 'invoice' | 'waiting' | 'draft' | 'done';

/** Sent, no answer, and past its validity date. */
export function quoteLapsed(q: Pick<Quote, 'status' | 'valid'>, today: string = todayISO()): boolean {
  return q.status === 'sent' && daysUntil(q.valid, today) < 0;
}

export function quoteUrgency(q: Pick<Quote, 'status' | 'valid'>, today: string = todayISO()): QuoteUrgency {
  if (q.status === 'accepted') return 'invoice';
  if (q.status === 'draft') return 'draft';
  if (q.status === 'sent' && !quoteLapsed(q, today)) return 'waiting';
  return 'done';
}

/** The pill of a quote row: a sent quote past its date reads « Expiré ». */
export function quoteRowStatus(q: Pick<Quote, 'status' | 'valid'>, today: string = todayISO()): RowStatus {
  return quoteLapsed(q, today) ? QUOTE_STATUS.expired : QUOTE_STATUS[q.status];
}

/** The rows in group order: unanswered ones expiring soonest first, the others as they came. */
export function quoteOrder<T extends Pick<Quote, 'status' | 'valid'>>(rows: T[], today: string = todayISO()): T[] {
  const waiting: T[] = [], rest: T[] = [];
  for (const r of rows) (quoteUrgency(r, today) === 'waiting' ? waiting : rest).push(r);
  return [...waiting.sort((a, b) => a.valid.localeCompare(b.valid)), ...rest];
}

/** The grey line under a sent quote's « valide jusqu’au » date; null for the others. */
export function quoteValidHint(q: Pick<Quote, 'status' | 'valid'>, today: string = todayISO()): { text: string; urgent: boolean } | null {
  if (q.status !== 'sent') return null;
  const d = daysUntil(q.valid, today);
  if (d < 0) return { text: 'expiré', urgent: true };
  if (d === 0) return { text: 'expire aujourd’hui', urgent: true };
  return { text: `expire dans ${d}${NBSP}j`, urgent: d <= QUOTE_URGENT_DAYS };
}

/** A group header's context: « 2 devis acceptés · 4 100 000 F CFA », « 18 devis facturés, refusés ou expirés ». */
export function quoteGroupSummary(key: QuoteUrgency, rows: Pick<Quote, 'amount'>[]): string {
  const total = `${fmt(rows.reduce((s, r) => s + r.amount, 0))}${NBSP}F${NBSP}CFA`;
  const n = `${rows.length}${NBSP}devis`;
  switch (key) {
    case 'invoice': return `${n} ${rows.length === 1 ? 'accepté' : 'acceptés'} · ${total}`;
    case 'waiting': return `${n} · ${total}`;
    case 'draft':   return plural(rows.length, 'brouillon', 'brouillons');
    case 'done':    return `${n} ${rows.length === 1 ? 'facturé, refusé ou expiré' : 'facturés, refusés ou expirés'}`;
  }
}

export interface QuoteListFigures {
  /** Sent, still valid, no answer; how many expire within SOON_DAYS. */
  waiting: Figure & { soon: number };
  /** Accepted, not invoiced yet. */
  toInvoice: Figure;
  /** Won (accepted or invoiced) out of those answered or expired. No change: the answer's date isn't stored. */
  rate: { won: number; decided: number; percent: number | null };
  /** Issued (drafts left out) in the last 90 days, and in the 90 days before. */
  quoted90: Figure & { previous: number; changePct: number | null };
}

/** The four figures above the Devis list. */
export function quoteListFigures(quotes: Quote[], today: string = todayISO()): QuoteListFigures {
  const sum = (list: Quote[]) => list.reduce((s, q) => s + q.amount, 0);
  const waiting = quotes.filter(q => quoteUrgency(q, today) === 'waiting');
  const toInvoice = quotes.filter(q => q.status === 'accepted');
  const won = quotes.filter(q => q.status === 'accepted' || q.status === 'invoiced').length;
  const decided = quotes.filter(q => q.status !== 'draft' && (q.status !== 'sent' || quoteLapsed(q, today))).length;
  // Days 0–89 before today, then 90–179
  const issued = quotes.filter(q => q.status !== 'draft');
  const age = (q: Quote) => -daysUntil(q.issued, today);
  const now = issued.filter(q => age(q) >= 0 && age(q) < 90);
  const before = issued.filter(q => age(q) >= 90 && age(q) < 180);
  const amount = sum(now), previous = sum(before);
  return {
    waiting: { amount: sum(waiting), count: waiting.length, soon: waiting.filter(q => daysUntil(q.valid, today) <= SOON_DAYS).length },
    toInvoice: { amount: sum(toInvoice), count: toInvoice.length },
    rate: { won, decided, percent: decided ? Math.round((won / decided) * 100) : null },
    quoted90: { amount, count: now.length, previous, changePct: deltaPct(amount, previous) },
  };
}

/** The strip's cards, each with one grey line « sur quoi ». */
export function quoteStripItems(f: QuoteListFigures): StripItem[] {
  const devis = (n: number) => `${n}${NBSP}devis`;
  return [
    {
      label: 'En attente de réponse', value: compact(f.waiting.amount), unit: 'F CFA',
      note: f.waiting.count === 0 ? 'Aucun devis en attente'
        : f.waiting.soon > 0 ? `${devis(f.waiting.count)} · dont ${f.waiting.soon} ${f.waiting.soon === 1 ? 'expire' : 'expirent'} sous ${SOON_DAYS}${NBSP}j`
        : devis(f.waiting.count),
    },
    {
      label: 'Acceptés à facturer', value: compact(f.toInvoice.amount), unit: 'F CFA',
      note: f.toInvoice.count === 0 ? 'Aucun devis à facturer' : devis(f.toInvoice.count),
    },
    {
      label: 'Taux d’acceptation', value: f.rate.percent === null ? '—' : `${f.rate.percent}${NBSP}%`,
      note: f.rate.decided === 0 ? 'Aucun devis décidé' : `sur ${devis(f.rate.decided)} ${f.rate.decided === 1 ? 'décidé' : 'décidés'}`,
    },
    {
      label: 'Devisé sur 90 jours', value: compact(f.quoted90.amount), unit: 'F CFA',
      delta: f.quoted90.changePct === null ? undefined : deltaPill(f.quoted90.changePct),
      note: f.quoted90.previous > 0 ? 'vs 90 jours précédents' : `${devis(f.quoted90.count)} · rien sur les 90${NBSP}j d’avant`,
    },
  ];
}

/** « Émis il y a 9 j », « Émis aujourd’hui », « Émis le 3 décembre » for a date ahead. */
function issuedAgo(issued: string, today: string): string {
  const d = -daysUntil(issued, today);
  if (d === 0) return 'Émis aujourd’hui';
  return d > 0 ? `Émis il y a ${d}${NBSP}j` : `Émis le ${fmtDate(issued)}`;
}

/** The grey line of the quote's Statut card: « Émis il y a 9 j · sans réponse · expire dans 3 j (10 décembre) ». */
export function quoteStatusLine(q: Pick<Quote, 'status' | 'issued' | 'valid'>, today: string = todayISO()): string {
  if (q.status === 'draft') return 'Brouillon · pas encore envoyé';
  const head = issuedAgo(q.issued, today);
  switch (q.status) {
    case 'sent': {
      const d = daysUntil(q.valid, today);
      const when = d < 0 ? `expiré le ${fmtDate(q.valid)}`
        : d === 0 ? 'expire aujourd’hui'
        : `expire dans ${d}${NBSP}j (${fmtDate(q.valid)})`;
      return `${head} · sans réponse · ${when}`;
    }
    case 'accepted': return `${head} · accepté · à facturer`;
    case 'declined': return `${head} · refusé`;
    case 'expired':  return `${head} · expiré le ${fmtDate(q.valid)}`;
    case 'invoiced': return `${head} · facturé`;
  }
}

/** The green line after a client's answer: « DEV-0118 · SOFITEX marqué accepté ». */
export function quoteAnswerText(id: string, clientName: string, status: 'accepted' | 'declined'): string {
  return `${id} · ${clientName} marqué ${status === 'accepted' ? 'accepté' : 'refusé'}`;
}

/** The grey detail of that line in the list: where the row goes when the line is gone. */
export function quoteAnswerSub(status: 'accepted' | 'declined', seconds: number): string {
  const quoted = (s: string) => `«${NBSP}${s}${NBSP}»`;
  return status === 'accepted'
    ? `Le bouton ${quoted('Facturer')} apparaît dans ${seconds}${NBSP}s`
    : `Rangé dans ${quoted('Terminés')} dans ${seconds}${NBSP}s`;
}
