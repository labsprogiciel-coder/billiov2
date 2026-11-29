// Platform admin (PRO-250). Every call is a database function that checks the caller is a
// platform admin and writes the admin log; the tables themselves are closed to the app.

import { supabase } from '@/lib/supabase';
import {
  addDays, addMonths, effectivePlan, paymentPeriod, DUE_SOON_DAYS,
  type AdminLogEntry, type AdminMember, type AdminOrg, type AdminOrgRecord, type AdminOverview,
  type AdminPayment, type ModuleKey, type OrgModules, type OrgState, type PaymentMethod, type SubscriptionPayment,
} from '@/lib/admin';
import type { PlanId, PlanStatus } from '@/lib/plans';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const strOrNull = (v: unknown) => (v ? String(v) : null);

function toOrg(r: Record<string, unknown>): AdminOrg {
  return {
    id: str(r.id), name: str(r.name) || 'Sans nom', ifu: str(r.ifu), rccm: str(r.rccm), city: str(r.city), country: str(r.country),
    email: str(r.email), phone: str(r.phone), createdAt: str(r.created_at),
    plan: (str(r.plan) || 'solo') as PlanId, planStatus: (str(r.plan_status) || 'free') as PlanStatus,
    effectivePlan: (str(r.effective_plan) || 'solo') as PlanId,
    paidUntil: strOrNull(r.paid_until), trialUntil: strOrNull(r.trial_until),
    suspendedAt: strOrNull(r.suspended_at), suspendedReason: str(r.suspended_reason),
    modules: (r.modules && typeof r.modules === 'object' ? r.modules : {}) as OrgModules,
    state: (str(r.state) || 'free') as OrgState,
    invoicesMonth: Number(r.invoices_month ?? 0), invoicesTotal: Number(r.invoices_total ?? 0),
    members: Number(r.members ?? 0), lastActivity: strOrNull(r.last_activity),
  };
}

const toMember = (r: Record<string, unknown>): AdminMember =>
  ({ userId: str(r.user_id), name: str(r.name), email: str(r.email), role: str(r.role), lastSignInAt: strOrNull(r.last_sign_in_at) });

const toPayment = (r: Record<string, unknown>): SubscriptionPayment => ({
  id: str(r.id), method: str(r.method) as PaymentMethod, amount: Number(r.amount), receivedOn: str(r.received_on),
  reference: str(r.reference), bank: str(r.bank), note: str(r.note), plan: str(r.plan) as PlanId,
  periodFrom: str(r.period_from), periodTo: str(r.period_to), byName: str(r.created_by_name),
});

const toLog = (r: Record<string, unknown>): AdminLogEntry => ({
  id: str(r.id), at: str(r.at), adminName: str(r.admin_name), action: str(r.action),
  detail: (r.detail && typeof r.detail === 'object' ? r.detail : {}) as Record<string, unknown>,
});

/** A database error of the admin functions; `hint` names the rule that refused. */
export class AdminError extends Error {
  hint: string | undefined;
  constructor(hint: string | undefined, message: string) { super(message); this.hint = hint; }
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new AdminError(error.hint ?? undefined, error.message);
  return data as T;
}

// ── Demo mode: organisations kept in memory ─────────────────────────────────
const today = () => new Date().toISOString().slice(0, 10);
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

interface MockOrg { org: AdminOrg; team: AdminMember[]; payments: SubscriptionPayment[]; log: AdminLogEntry[] }
let mockSeq = 0;
const mockId = () => `mock-${++mockSeq}`;

function mockState(o: AdminOrg): OrgState {
  if (o.suspendedAt) return 'suspended';
  if (o.plan === 'solo') return 'free';
  const end = o.planStatus === 'trialing' ? o.trialUntil : o.paidUntil;
  if (o.planStatus === 'trialing') return end && end < today() ? 'expired' : 'trial';
  if (end && end < today()) return 'expired';
  return end && end < addDays(today(), DUE_SOON_DAYS) ? 'due' : 'paid';
}
function refresh(o: AdminOrg): AdminOrg {
  o.state = mockState(o);
  const end = (d: string | null) => (d ? `${d}T23:59:59Z` : null);
  o.effectivePlan = effectivePlan({ plan: o.plan, planStatus: o.planStatus, planRenewsAt: end(o.paidUntil), trialEndsAt: end(o.trialUntil) });
  return o;
}
function seedOrg(name: string, ifu: string, plan: PlanId, status: PlanStatus, endInDays: number | null, invoicesMonth: number, members: number, lastDays: number, suspended = false): MockOrg {
  const end = endInDays === null ? null : addDays(today(), endInDays);
  const slug = name.toLowerCase().normalize('NFD').replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
  const org = refresh({
    id: mockId(), name, ifu, rccm: '', city: 'Ouagadougou', country: 'Burkina Faso', email: `contact@${slug}.example`, phone: '70 00 00 00', createdAt: ago(75),
    plan, planStatus: status, effectivePlan: plan,
    paidUntil: status === 'trialing' ? null : end, trialUntil: status === 'trialing' ? end : null,
    suspendedAt: suspended ? ago(20) : null, suspendedReason: suspended ? 'Chèque impayé' : '',
    modules: {}, state: 'free', invoicesMonth, invoicesTotal: invoicesMonth * 9, members, lastActivity: ago(lastDays),
  });
  const team: AdminMember[] = Array.from({ length: members }, (_, i) => ({
    userId: mockId(), name: ['Awa Ouédraogo', 'Serge Kaboré', 'Mariam Zongo', 'Paul Sawadogo', 'Aïcha Traoré', 'Issa Compaoré', 'Fatou Diallo'][i % 7],
    email: `membre${i + 1}@${slug}.example`, role: i === 0 ? 'owner' : i === 1 ? 'accountant' : 'member', lastSignInAt: ago(lastDays + i),
  }));
  return { org, team, payments: [], log: [] };
}
const mockOrgs: MockOrg[] = MOCK ? [
  seedOrg('Quincaillerie du Kadiogo', '00180457 Z', 'business', 'active', 32, 118, 3, 0),
  seedOrg('Cabinet Sawadogo & Associés', '00091245 K', 'cabinet', 'active', 105, 64, 7, 1),
  seedOrg('Faso Bâtiment SA', '00067890 B', 'business', 'active', 6, 203, 5, 0),
  seedOrg('Pharmacie du Progrès', '00145778 M', 'business', 'trialing', 9, 27, 2, 2),
  seedOrg('Atelier Couture Wend-Kuni', '00201133 T', 'solo', 'free', null, 4, 1, 5),
  seedOrg('Transport Nakambé SARL', '00077654 P', 'business', 'active', -12, 0, 4, 13),
  seedOrg('Garage Tampouy Auto', '00156902 R', 'solo', 'free', null, 2, 1, 21),
  seedOrg('Imprimerie du Sahel', '00122087 D', 'business', 'active', -60, 0, 2, 58, true),
] : [];
// A few payments already received in the demo, so the payments page has something to show
if (MOCK) {
  const pay = (i: number, method: PaymentMethod, amount: number, daysAgo: number, from: string, months: number, reference = '', bank = '') => {
    const m = mockOrgs[i];
    m.payments.push({ id: mockId(), method, amount, receivedOn: addDays(today(), -daysAgo), reference, bank, note: '',
      plan: m.org.plan, periodFrom: from, periodTo: addDays(addMonths(from, months), -1), byName: 'Serge W.' });
  };
  const end = (i: number) => mockOrgs[i].org.paidUntil ?? today();
  pay(0, 'mobile_money', 25000, 5, addDays(addMonths(end(0), -1), 1), 1, 'PP241124.1032.B77');
  pay(0, 'cheque', 25000, 33, addDays(addMonths(end(0), -2), 1), 1, '0045127', 'BCB');
  pay(1, 'transfer', 180000, 12, addDays(addMonths(end(1), -6), 1), 6, 'VIR-2026-1187', 'Coris Bank');
  pay(2, 'mobile_money', 75000, 85, addDays(addMonths(end(2), -3), 1), 3, 'MM0905-55120');
  pay(5, 'cash', 25000, 42, addDays(addMonths(end(5), -1), 1), 1);
  for (const m of mockOrgs) m.payments.sort((x, y) => y.receivedOn.localeCompare(x.receivedOn));
}
function mockFind(id: string): MockOrg {
  const m = mockOrgs.find(x => x.org.id === id);
  if (!m) throw new AdminError('org_not_found', 'org_not_found');
  return m;
}
const snapshot = (o: AdminOrg) => ({ plan: o.plan, plan_status: o.planStatus, paid_until: o.paidUntil, trial_until: o.trialUntil, suspended: !!o.suspendedAt, modules: { ...o.modules } });
function mockChange(id: string, action: string, detail: Record<string, unknown>, change: (o: AdminOrg, m: MockOrg) => void) {
  const m = mockFind(id);
  const before = snapshot(m.org);
  change(m.org, m);
  refresh(m.org);
  m.log.unshift({ id: mockId(), at: new Date().toISOString(), adminName: 'Serge W.', action, detail: { ...detail, before, after: snapshot(m.org) } });
}

// ── Reading ─────────────────────────────────────────────────────────────────
/** True when the signed-in user runs Billio. A failure reads as « no ». */
export async function fetchIsPlatformAdmin(): Promise<boolean> {
  if (MOCK) return true;
  try {
    const { data, error } = await supabase.rpc('is_platform_admin');
    return !error && data === true;
  } catch {
    return false;
  }
}

export async function fetchAdminOverview(): Promise<AdminOverview> {
  if (MOCK) {
    const all = mockOrgs.map(m => m.org);
    const count = (...s: OrgState[]) => all.filter(o => s.includes(o.state)).length;
    return {
      orgs: all.length, orgsNew: 0, active: all.filter(o => o.invoicesMonth > 0).length,
      invoicesMonth: all.reduce((n, o) => n + o.invoicesMonth, 0),
      due: count('due'), expired: count('expired'), paid: count('paid', 'due'), trial: count('trial'), suspended: count('suspended'),
    };
  }
  const r = await rpc<Record<string, unknown>>('admin_overview');
  const n = (k: string) => Number(r?.[k] ?? 0);
  return { orgs: n('orgs'), orgsNew: n('orgs_new'), active: n('active'), invoicesMonth: n('invoices_month'), due: n('due'), expired: n('expired'), paid: n('paid'), trial: n('trial'), suspended: n('suspended') };
}

export async function fetchAdminOrgs(): Promise<AdminOrg[]> {
  if (MOCK) return mockOrgs.map(m => ({ ...m.org }));
  return (await rpc<Record<string, unknown>[]>('admin_list_orgs', { p_search: '', p_filter: 'all' }) ?? []).map(toOrg);
}

export async function fetchAdminOrg(id: string): Promise<AdminOrgRecord> {
  if (MOCK) {
    const m = mockFind(id);
    return { org: { ...m.org, modules: { ...m.org.modules } }, usage: { quotesMonth: Math.round(m.org.invoicesMonth / 5), clients: m.org.invoicesTotal % 240 }, team: m.team, payments: [...m.payments], log: [...m.log] };
  }
  const r = await rpc<Record<string, unknown>>('admin_get_org', { p_org: id });
  const usage = (r.usage ?? {}) as Record<string, unknown>;
  const list = (k: string) => (Array.isArray(r[k]) ? r[k] : []) as Record<string, unknown>[];
  return {
    org: toOrg(r.org as Record<string, unknown>),
    usage: { quotesMonth: Number(usage.quotes_month ?? 0), clients: Number(usage.clients ?? 0) },
    team: list('team').map(toMember), payments: list('payments').map(toPayment), log: list('log').map(toLog),
  };
}

export async function fetchAdminPayments(): Promise<AdminPayment[]> {
  if (MOCK) {
    return mockOrgs.flatMap(m => m.payments.map(p => ({ ...p, orgId: m.org.id, orgName: m.org.name, orgIfu: m.org.ifu })))
      .sort((a, b) => b.receivedOn.localeCompare(a.receivedOn));
  }
  return (await rpc<Record<string, unknown>[]>('admin_list_payments') ?? [])
    .map(r => ({ ...toPayment(r), orgId: str(r.org_id), orgName: str(r.org_name) || 'Sans nom', orgIfu: str(r.org_ifu) }));
}

// ── Writing ─────────────────────────────────────────────────────────────────
export async function adminSetPlan(id: string, plan: PlanId, reason: string): Promise<void> {
  if (MOCK) {
    return mockChange(id, 'plan', { reason: reason.trim() || null }, o => {
      const wasTrial = o.planStatus === 'trialing' && o.plan !== 'solo';
      o.plan = plan;
      if (plan === 'solo') { o.planStatus = 'free'; o.paidUntil = null; o.trialUntil = null; } else if (!wasTrial) o.planStatus = 'active';
    });
  }
  await rpc('admin_set_plan', { p_org: id, p_plan: plan, p_reason: reason });
}

export async function adminGrantTrial(id: string, plan: PlanId, days: number): Promise<void> {
  if (MOCK) return mockChange(id, 'trial', { days }, o => { o.plan = plan; o.planStatus = 'trialing'; o.paidUntil = null; o.trialUntil = addDays(today(), days); });
  await rpc('admin_grant_trial', { p_org: id, p_plan: plan, p_days: days });
}

export async function adminExtend(id: string, until: string, reason: string): Promise<void> {
  if (MOCK) {
    return mockChange(id, 'extend', { reason: reason.trim() || null }, o => {
      if (o.plan === 'solo') throw new AdminError('solo_has_no_end', 'solo_has_no_end');
      if (o.planStatus === 'trialing') o.trialUntil = until; else { o.planStatus = 'active'; o.paidUntil = until; }
    });
  }
  await rpc('admin_extend', { p_org: id, p_until: until, p_reason: reason });
}

export interface PaymentInput {
  plan: PlanId; method: PaymentMethod; amount: number; receivedOn: string;
  length: { months: number } | { until: string };
  reference: string; bank: string; note: string;
}

/** Returns the day the subscription is now paid until. */
export async function adminRecordPayment(id: string, p: PaymentInput): Promise<string> {
  if (MOCK) {
    const period = paymentPeriod(mockFind(id).org, p.length, today());
    if (!period) throw new AdminError('invalid_period', 'invalid_period');
    mockChange(id, 'payment', { method: p.method, amount: p.amount, received_on: p.receivedOn, period_from: period.from, period_to: period.to }, (o, m) => {
      m.payments.unshift({ id: mockId(), method: p.method, amount: p.amount, receivedOn: p.receivedOn, reference: p.reference.trim(), bank: p.bank.trim(), note: p.note.trim(), plan: p.plan, periodFrom: period.from, periodTo: period.to, byName: 'Serge W.' });
      o.plan = p.plan; o.planStatus = 'active'; o.paidUntil = period.to;
    });
    return period.to;
  }
  return str(await rpc<string>('admin_record_payment', {
    p_org: id, p_plan: p.plan, p_method: p.method, p_amount: p.amount, p_received_on: p.receivedOn,
    p_months: 'months' in p.length ? p.length.months : null, p_until: 'until' in p.length ? p.length.until : null,
    p_reference: p.reference, p_bank: p.bank, p_note: p.note,
  }));
}

export async function adminSetSuspended(id: string, suspended: boolean, reason: string): Promise<void> {
  if (MOCK) {
    return mockChange(id, suspended ? 'suspend' : 'resume', { reason: reason.trim() || null }, o => {
      o.suspendedAt = suspended ? new Date().toISOString() : null; o.suspendedReason = suspended ? reason.trim() : '';
    });
  }
  await rpc('admin_set_suspended', { p_org: id, p_suspended: suspended, p_reason: reason });
}

/** `on`: true or false forces the module; null goes back to the plan's rule. */
export async function adminSetModule(id: string, module: ModuleKey, on: boolean | null): Promise<void> {
  if (MOCK) return mockChange(id, 'module', { module, on }, o => { if (on === null) delete o.modules[module]; else o.modules[module] = on; });
  await rpc('admin_set_module', { p_org: id, p_module: module, p_on: on });
}

