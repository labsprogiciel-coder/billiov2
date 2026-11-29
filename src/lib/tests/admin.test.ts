// Platform admin (PRO-250): the rules the app shares with the database.

import { describe, expect, it } from 'vitest';
import {
  addDays, addMonths, adminErrorMessage, daysBetween, effectivePlan, isAccountingFeature, logText, moduleOn,
  paymentFigures, paymentPeriod, paymentsCsvRows, stateText, subscriptionEnd, type AdminPayment,
} from '@/lib/admin';
import { fmtAgo, fmtDay } from '@/lib/admin-format';

const NOW = new Date('2026-11-29T10:00:00Z');
const TODAY = '2026-11-29';

describe('dates', () => {
  it('adds days and months like the database', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addMonths('2026-11-29', 1)).toBe('2026-12-29');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
    expect(addMonths('2026-12-15', 12)).toBe('2027-12-15');
    expect(daysBetween('2026-11-29', '2026-12-31')).toBe(32);
    expect(daysBetween('2026-11-29', '2026-11-17')).toBe(-12);
  });

  it('shows a day without shifting it, and how long ago', () => {
    expect(fmtDay('2026-12-31')).toBe('31 déc. 2026');
    expect(fmtAgo('2026-11-29T08:00:00', new Date('2026-11-29T18:00:00'))).toBe('aujourd’hui');
    expect(fmtAgo('2026-11-28T23:00:00', new Date('2026-11-29T01:00:00'))).toBe('hier');
    expect(fmtAgo('2026-11-16T12:00:00', new Date('2026-11-29T12:00:00'))).toBe('il y a 13 j');
  });
});

describe('effectivePlan', () => {
  const org = (o: Partial<Parameters<typeof effectivePlan>[0]>) =>
    effectivePlan({ plan: 'business', planStatus: 'active', planRenewsAt: null, trialEndsAt: null, ...o }, NOW);

  it('keeps a paid plan that has no date, or is paid for today', () => {
    expect(org({})).toBe('business');
    expect(org({ planRenewsAt: '2026-11-29T23:59:59Z' })).toBe('business');
    expect(org({ plan: 'cabinet', planRenewsAt: '2027-03-31T23:59:59Z' })).toBe('cabinet');
  });

  it('counts a plan past its date as Solo', () => {
    expect(org({ planRenewsAt: '2026-11-28T23:59:59Z' })).toBe('solo');
    expect(org({ plan: 'enterprise', planRenewsAt: '2026-01-01T00:00:00Z' })).toBe('solo');
  });

  it('follows the end of a trial, not an older paid date', () => {
    expect(org({ planStatus: 'trialing', trialEndsAt: '2026-12-08T23:59:59Z' })).toBe('business');
    expect(org({ planStatus: 'trialing', trialEndsAt: '2026-11-20T23:59:59Z' })).toBe('solo');
    expect(org({ planStatus: 'trialing', trialEndsAt: '2026-12-08T23:59:59Z', planRenewsAt: '2026-01-01T00:00:00Z' })).toBe('business');
    // Paid after a trial: the old trial date no longer matters
    expect(org({ planStatus: 'active', trialEndsAt: '2026-01-01T00:00:00Z', planRenewsAt: '2027-01-01T00:00:00Z' })).toBe('business');
  });

  it('leaves Solo as it is', () => {
    expect(org({ plan: 'solo', planStatus: 'free', planRenewsAt: '2020-01-01T00:00:00Z' })).toBe('solo');
  });
});

describe('paymentPeriod', () => {
  const paid = { plan: 'business', planStatus: 'active', paidUntil: '2026-12-31', trialUntil: null } as const;

  it('follows what is already paid', () => {
    expect(paymentPeriod(paid, { months: 3 }, TODAY)).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(paymentPeriod(paid, { months: 1 }, TODAY)).toEqual({ from: '2027-01-01', to: '2027-01-31' });
  });

  it('starts today for Solo, an expired plan, or a paid plan with no date', () => {
    const month = { from: TODAY, to: '2026-12-28' };
    expect(paymentPeriod({ plan: 'solo', planStatus: 'free', paidUntil: null, trialUntil: null }, { months: 1 }, TODAY)).toEqual(month);
    expect(paymentPeriod({ ...paid, paidUntil: '2026-11-17' }, { months: 1 }, TODAY)).toEqual(month);
    expect(paymentPeriod({ ...paid, paidUntil: null }, { months: 1 }, TODAY)).toEqual(month);
  });

  it('starts the day after a running trial', () => {
    expect(paymentPeriod({ plan: 'business', planStatus: 'trialing', paidUntil: null, trialUntil: '2026-12-08' }, { months: 1 }, TODAY))
      .toEqual({ from: '2026-12-09', to: '2027-01-08' });
  });

  it('is paid through today when the last paid day is today', () => {
    expect(paymentPeriod({ ...paid, paidUntil: TODAY }, { months: 1 }, TODAY)).toEqual({ from: '2026-11-30', to: '2026-12-29' });
  });

  it('takes a date, and refuses one before the start', () => {
    expect(paymentPeriod(paid, { until: '2027-06-30' }, TODAY)).toEqual({ from: '2027-01-01', to: '2027-06-30' });
    expect(paymentPeriod(paid, { until: '2026-12-31' }, TODAY)).toBeNull();
    expect(paymentPeriod(paid, { until: '' }, TODAY)).toBeNull();
    expect(paymentPeriod(paid, { months: 0 }, TODAY)).toBeNull();
    expect(paymentPeriod(paid, { months: 1.5 }, TODAY)).toBeNull();
    expect(paymentPeriod(paid, { months: 37 }, TODAY)).toBeNull();
  });
});

describe('what the list shows', () => {
  const o = (state: Parameters<typeof stateText>[0]['state'], extra: object = {}) =>
    ({ state, plan: 'business', planStatus: 'active', paidUntil: null, trialUntil: null, ...extra }) as Parameters<typeof stateText>[0];

  it('says how long is left or overdue', () => {
    expect(stateText(o('trial', { planStatus: 'trialing', trialUntil: '2026-12-08' }), TODAY)).toBe('Essai, 9 j restants');
    expect(stateText(o('trial', { planStatus: 'trialing', trialUntil: TODAY }), TODAY)).toBe('Essai, dernier jour');
    expect(stateText(o('due', { paidUntil: '2026-12-05' }), TODAY)).toBe('Échéance dans 6 j');
    expect(stateText(o('due', { paidUntil: TODAY }), TODAY)).toBe('Échéance aujourd’hui');
    expect(stateText(o('expired', { paidUntil: '2026-11-17' }), TODAY)).toBe('Échu depuis 12 j');
    expect(stateText(o('paid', { paidUntil: '2027-03-31' }), TODAY)).toBe('Actif');
    expect(stateText(o('paid'), TODAY)).toBe('Actif');
    expect(stateText(o('suspended', { paidUntil: '2026-11-17' }), TODAY)).toBe('Suspendu');
    expect(stateText(o('free', { plan: 'solo', planStatus: 'free' }), TODAY)).toBe('Gratuit');
  });

  it('reads the end of the subscription from the trial or the paid date', () => {
    expect(subscriptionEnd({ plan: 'business', planStatus: 'trialing', paidUntil: '2026-01-01', trialUntil: '2026-12-08' })).toBe('2026-12-08');
    expect(subscriptionEnd({ plan: 'business', planStatus: 'active', paidUntil: '2026-12-31', trialUntil: '2026-01-01' })).toBe('2026-12-31');
    expect(subscriptionEnd({ plan: 'solo', planStatus: 'free', paidUntil: '2026-12-31', trialUntil: null })).toBeNull();
  });
});

describe('logText', () => {
  const after = { plan: 'business', plan_status: 'active', paid_until: '2026-12-31', trial_until: null };
  it('puts each action in words', () => {
    expect(logText({ action: 'payment', detail: { method: 'mobile_money', amount: 25000, after } }))
      .toBe('Paiement saisi : 25 000 F CFA, mobile money. Business, payé jusqu’au 31 déc. 2026.');
    expect(logText({ action: 'plan', detail: { reason: 'premier paiement', before: { plan: 'solo' }, after } }))
      .toBe('Plan changé : Solo → Business. Motif : premier paiement.');
    expect(logText({ action: 'plan', detail: { reason: null, before: { plan: 'business' }, after: { plan: 'cabinet' } } })).toBe('Plan changé : Business → Cabinet.');
    expect(logText({ action: 'trial', detail: { days: 14, after: { plan: 'business', trial_until: '2026-12-13' } } }))
      .toBe('Essai Business de 14 jours accordé, jusqu’au 13 déc. 2026.');
    expect(logText({ action: 'extend', detail: { reason: 'geste commercial', after } })).toBe('Prolongé sans paiement jusqu’au 31 déc. 2026. Motif : geste commercial.');
    expect(logText({ action: 'extend', detail: { after: { plan_status: 'trialing', trial_until: '2026-12-20', paid_until: null } } })).toBe('Prolongé sans paiement jusqu’au 20 déc. 2026.');
    expect(logText({ action: 'suspend', detail: { reason: 'Chèque impayé' } })).toBe('Compte suspendu. Motif : Chèque impayé.');
    expect(logText({ action: 'resume', detail: {} })).toBe('Compte réactivé.');
    expect(logText({ action: 'module', detail: { module: 'stock', on: true } })).toBe('Module Stock activé.');
    expect(logText({ action: 'module', detail: { module: 'accounting', on: false } })).toBe('Module Comptabilité désactivé.');
    expect(logText({ action: 'module', detail: { module: 'assistant', on: null } })).toBe('Module Assistant : retour à la règle du plan.');
    expect(logText({ action: 'later', detail: {} })).toBe('later');
  });
});

describe('modules and errors', () => {
  it('lets Billio force a module, else follows the default', () => {
    expect(moduleOn({}, 'accounting', false)).toBe(false);
    expect(moduleOn({}, 'stock', true)).toBe(true);
    expect(moduleOn({ accounting: true }, 'accounting', false)).toBe(true);
    expect(moduleOn({ stock: false }, 'stock', true)).toBe(false);
  });

  it('knows which plan features the accounting module opens', () => {
    expect(isAccountingFeature('accounting_syscohada')).toBe(true);
    expect(isAccountingFeature('fixed_assets')).toBe(true);
    expect(isAccountingFeature('quotes')).toBe(false);
  });

  it('has a message for each refusal', () => {
    expect(adminErrorMessage('not_platform_admin')).toMatch(/équipe Billio/);
    expect(adminErrorMessage('invalid_period')).toMatch(/période/);
    expect(adminErrorMessage(undefined)).toMatch(/Réessayez/);
  });
});

describe('payments page', () => {
  const p = (receivedOn: string, amount: number, extra: Partial<AdminPayment> = {}): AdminPayment => ({
    id: receivedOn, method: 'cheque', amount, receivedOn, reference: '0045893', bank: 'Coris Bank', note: '', plan: 'business',
    periodFrom: '2027-01-01', periodTo: '2027-03-31', byName: 'Serge', orgId: 'o1', orgName: 'Kadiogo', orgIfu: '00180457 Z', ...extra,
  });

  it('sums the month and the year', () => {
    const rows = [p('2026-11-29', 75000), p('2026-11-02', 25000), p('2026-10-30', 25000), p('2025-12-30', 99000)];
    expect(paymentFigures(rows, TODAY)).toEqual({ month: 100000, monthCount: 2, year: 125000 });
    expect(paymentFigures([], TODAY)).toEqual({ month: 0, monthCount: 0, year: 0 });
  });

  it('exports one row per payment, the amount as a number', () => {
    expect(paymentsCsvRows([p('2026-11-29', 75000, { method: 'mobile_money', bank: '' })])).toEqual([
      ['2026-11-29', 'Kadiogo', '00180457 Z', 'Business', 'Mobile money', '', '0045893', 75000, '2027-01-01', '2027-03-31', 'Serge', ''],
    ]);
  });
});
