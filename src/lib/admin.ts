// Platform admin (PRO-250): what Billio's own back office shows of an organisation, and the rules
// the app shares with the database (supabase/migrations/20261206_platform_admin.sql).

import { PLAN_LABELS, type PlanId, type PlanStatus } from '@/lib/plans';

export type OrgState = 'suspended' | 'trial' | 'expired' | 'due' | 'paid' | 'free';
export type ModuleKey = 'stock' | 'accounting' | 'assistant';
/** A module forced on or off for one organisation; a missing key follows the plan and the build. */
export type OrgModules = Partial<Record<ModuleKey, boolean>>;
export type PaymentMethod = 'mobile_money' | 'cheque' | 'cash' | 'transfer';

export interface AdminOrg {
  id: string;
  name: string;
  ifu: string;
  rccm: string;
  city: string;
  country: string;
  email: string;
  phone: string;
  /** ISO timestamp, empty when unknown */
  createdAt: string;
  plan: PlanId;
  planStatus: PlanStatus;
  /** The plan that applies today: Solo once the subscription or the trial has run out */
  effectivePlan: PlanId;
  /** Last day paid (YYYY-MM-DD) */
  paidUntil: string | null;
  trialUntil: string | null;
  suspendedAt: string | null;
  suspendedReason: string;
  modules: OrgModules;
  state: OrgState;
  invoicesMonth: number;
  invoicesTotal: number;
  members: number;
  lastActivity: string | null;
}

export interface AdminMember { userId: string; name: string; email: string; role: string; lastSignInAt: string | null }

export interface SubscriptionPayment {
  id: string;
  method: PaymentMethod;
  amount: number;
  receivedOn: string;
  reference: string;
  bank: string;
  note: string;
  plan: PlanId;
  periodFrom: string;
  periodTo: string;
  byName: string;
}

/** A payment on /admin/paiements, with its organisation. */
export interface AdminPayment extends SubscriptionPayment { orgId: string; orgName: string; orgIfu: string }

export const PAYMENTS_CSV_HEADER = ['Reçu le', 'Entreprise', 'IFU', 'Plan', 'Moyen', 'Banque', 'Référence', 'Montant (F CFA)', 'Du', 'Au', 'Saisi par', 'Note'];

/** One CSV row per payment, dates as YYYY-MM-DD, the amount as a number. */
export function paymentsCsvRows(rows: AdminPayment[]): (string | number)[][] {
  return rows.map(p => [p.receivedOn, p.orgName, p.orgIfu, PLAN_LABELS[p.plan] ?? p.plan, METHOD_LABEL[p.method] ?? p.method,
    p.bank, p.reference, p.amount, p.periodFrom, p.periodTo, p.byName, p.note]);
}

/** What the payments page sums up: received this month, this year, and how many this month. */
export function paymentFigures(rows: Pick<AdminPayment, 'amount' | 'receivedOn'>[], today: string) {
  const month = today.slice(0, 7), year = today.slice(0, 4);
  const inMonth = rows.filter(p => p.receivedOn.startsWith(month));
  return {
    month: inMonth.reduce((n, p) => n + p.amount, 0),
    monthCount: inMonth.length,
    year: rows.filter(p => p.receivedOn.startsWith(year)).reduce((n, p) => n + p.amount, 0),
  };
}

export interface AdminLogEntry {
  id: string;
  at: string;
  adminName: string;
  action: string;
  detail: Record<string, unknown>;
}

export interface AdminOrgRecord {
  org: AdminOrg;
  usage: { quotesMonth: number; clients: number };
  team: AdminMember[];
  payments: SubscriptionPayment[];
  log: AdminLogEntry[];
}

export interface AdminOverview {
  orgs: number; orgsNew: number; active: number; invoicesMonth: number;
  due: number; expired: number; paid: number; trial: number; suspended: number;
}

export const ORG_STATE_LABEL: Record<OrgState, string> = {
  suspended: 'Suspendu', trial: 'Essai', expired: 'Échu', due: 'À échéance', paid: 'Actif', free: 'Gratuit',
};
/** Classes of DataTable's status pill */
export const ORG_STATE_CLASS: Record<OrgState, string> = {
  suspended: 'late', trial: 'wait', expired: 'late', due: 'partial', paid: 'paid', free: 'draft',
};
export const MODULE_LABEL: Record<ModuleKey, { name: string; help: string }> = {
  stock:      { name: 'Stock',        help: 'Suivi des quantités et numéros de série' },
  accounting: { name: 'Comptabilité', help: 'Journaux et états SYSCOHADA' },
  assistant:  { name: 'Assistant',    help: 'Questions et aide à la saisie' },
};
export const MODULE_KEYS: ModuleKey[] = ['stock', 'accounting', 'assistant'];
export const METHOD_LABEL: Record<PaymentMethod, string> = {
  mobile_money: 'Mobile money', cheque: 'Chèque', cash: 'Espèces', transfer: 'Virement',
};
export const ROLE_LABELS: Record<string, string> = {
  owner: 'Propriétaire', admin: 'Administrateur', accountant: 'Comptable', member: 'Membre', observer: 'Observateur',
};
export const PAID_PLANS: PlanId[] = ['business', 'cabinet', 'enterprise'];
/** Days before the end of a subscription from which it counts as « à échéance » */
export const DUE_SOON_DAYS = 15;

const DAY = 86_400_000;
const parseDay = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const dayISO = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(iso: string, days: number): string {
  return dayISO(parseDay(iso) + days * DAY);
}

/** Same day of the month `months` later, or that month's last day (31 Jan + 1 month = 28 Feb), as Postgres does. */
export function addMonths(iso: string, months: number): string {
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)) - 1, d = Number(iso.slice(8, 10));
  const lastDay = new Date(Date.UTC(y, m + months + 1, 0)).getUTCDate();
  return dayISO(Date.UTC(y, m + months, Math.min(d, lastDay)));
}

export function daysBetween(fromISO: string, toISO: string): number {
  return Math.round((parseDay(toISO) - parseDay(fromISO)) / DAY);
}

/**
 * The plan that applies now. A paid plan past the date it is paid until, or a trial past its end,
 * counts as Solo; a paid plan with no date has no end. Same rule as org_effective_plan() in the
 * database, which is the one that enforces the Solo limit.
 */
export function effectivePlan(
  o: { plan: PlanId; planStatus: PlanStatus; planRenewsAt: string | null; trialEndsAt: string | null },
  now: Date = new Date(),
): PlanId {
  if (o.plan === 'solo') return 'solo';
  const end = o.planStatus === 'trialing' ? o.trialEndsAt : o.planRenewsAt;
  return end && new Date(end).getTime() < now.getTime() ? 'solo' : o.plan;
}

/**
 * The period a payment received today pays for: it starts the day after what is already paid (or
 * on trial), or today when nothing is running. Same rule as admin_record_payment().
 */
export function paymentPeriod(
  org: Pick<AdminOrg, 'plan' | 'planStatus' | 'paidUntil' | 'trialUntil'>,
  length: { months: number } | { until: string },
  today: string,
): { from: string; to: string } | null {
  const running = org.plan === 'solo' ? null : org.planStatus === 'trialing' ? org.trialUntil : org.paidUntil;
  const from = running && running >= today ? addDays(running, 1) : today;
  const to = 'months' in length ? addDays(addMonths(from, length.months), -1) : length.until;
  if ('months' in length && (!Number.isInteger(length.months) || length.months < 1 || length.months > 36)) return null;
  return to >= from ? { from, to } : null;
}

/** « Payé jusqu'au 31 déc. 2026 », « Essai jusqu'au… », « Sans échéance », « — » for Solo */
export function subscriptionEnd(org: Pick<AdminOrg, 'plan' | 'planStatus' | 'paidUntil' | 'trialUntil'>): string | null {
  if (org.plan === 'solo') return null;
  return org.planStatus === 'trialing' ? org.trialUntil : org.paidUntil;
}

/** The pill next to an organisation: its state, with the days left or overdue when that matters. */
export function stateText(org: Pick<AdminOrg, 'state' | 'plan' | 'planStatus' | 'paidUntil' | 'trialUntil'>, today: string): string {
  const end = subscriptionEnd(org);
  const left = end ? daysBetween(today, end) : null;
  const days = (n: number) => `${n} j`;
  if (org.state === 'trial' && left !== null) return left === 0 ? 'Essai, dernier jour' : `Essai, ${days(left)} restants`;
  if (org.state === 'due' && left !== null) return left === 0 ? 'Échéance aujourd’hui' : `Échéance dans ${days(left)}`;
  if (org.state === 'expired' && left !== null) return `Échu depuis ${days(-left)}`;
  return ORG_STATE_LABEL[org.state];
}

const fmtDay = (iso: unknown) => typeof iso === 'string' && iso
  ? new Date(parseDay(iso)).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  : '';
const planName = (p: unknown) => PLAN_LABELS[p as PlanId] ?? String(p ?? '');
const obj = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});

/** One line of the admin log, in words. */
export function logText(entry: Pick<AdminLogEntry, 'action' | 'detail'>): string {
  const d = entry.detail, before = obj(d.before), after = obj(d.after);
  const reason = typeof d.reason === 'string' && d.reason ? ` Motif : ${d.reason}.` : '';
  const until = after.paid_until ? `, payé jusqu’au ${fmtDay(after.paid_until)}` : '';
  switch (entry.action) {
    case 'plan':
      return `Plan changé : ${planName(before.plan)} → ${planName(after.plan)}.${reason}`;
    case 'trial':
      return `Essai ${planName(after.plan)} de ${d.days} jours accordé, jusqu’au ${fmtDay(after.trial_until)}.`;
    case 'extend':
      return `Prolongé sans paiement jusqu’au ${fmtDay(after.plan_status === 'trialing' ? after.trial_until : after.paid_until)}.${reason}`;
    case 'payment':
      return `Paiement saisi : ${Number(d.amount).toLocaleString('fr-FR')} F CFA, ${(METHOD_LABEL[d.method as PaymentMethod] ?? String(d.method)).toLowerCase()}. ${planName(after.plan)}${until}.`;
    case 'suspend':
      return `Compte suspendu.${reason}`;
    case 'resume':
      return 'Compte réactivé.';
    case 'module': {
      const name = MODULE_LABEL[d.module as ModuleKey]?.name ?? String(d.module);
      return d.on === true ? `Module ${name} activé.` : d.on === false ? `Module ${name} désactivé.` : `Module ${name} : retour à la règle du plan.`;
    }
    default:
      return entry.action;
  }
}

/** Accounting features a forced-on accounting module opens whatever the plan. */
const ACCOUNTING_FEATURES = new Set(['accounting_syscohada', 'period_closing', 'fixed_assets']);
export const isAccountingFeature = (feature: string) => ACCOUNTING_FEATURES.has(feature);

/** A module's state for an organisation: forced by Billio, else the default of the build and plan. */
export function moduleOn(modules: OrgModules, key: ModuleKey, fallback: boolean): boolean {
  return modules[key] ?? fallback;
}

/** Message shown for an error of the admin functions (hint of the database error). */
export function adminErrorMessage(hint: string | undefined): string {
  switch (hint) {
    case 'not_platform_admin': return 'Cette page est réservée à l’équipe Billio.';
    case 'org_not_found':      return 'Cette entreprise n’existe plus.';
    case 'invalid_period':     return 'La période payée n’est pas valable : elle doit finir après ce qui est déjà payé.';
    case 'invalid_date':       return 'La date n’est pas valable.';
    case 'invalid_amount':     return 'Le montant doit être supérieur à zéro.';
    case 'reason_required':    return 'Indiquez le motif de la suspension.';
    case 'solo_has_no_end':    return 'Le plan Solo n’a pas d’échéance : choisissez d’abord un plan payant.';
    default:                   return 'L’action n’a pas pu être enregistrée. Réessayez.';
  }
}
