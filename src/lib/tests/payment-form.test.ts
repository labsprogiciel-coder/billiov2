import { describe, expect, it } from 'vitest';
import { fmt } from '@/data';
import {
  initialPaymentValues, netReceived, paymentFormError, paymentRef, readAmount, suggestedVatWithholding,
  PAY_METHODS, PAY_METHOD_LABEL, PAY_REF_PLACEHOLDER, type PaymentFormValues,
} from '@/lib/payment-form';

const base = (over: Partial<PaymentFormValues> = {}): PaymentFormValues =>
  ({ ...initialPaymentValues(100_000, '2026-12-07'), ...over });

describe('initialPaymentValues', () => {
  it('opens on the whole balance, cash, the given day, no withholding', () => {
    expect(initialPaymentValues(118_000, '2026-12-07')).toEqual({
      method: 'cash', amount: 118_000, ref: '', date: '2026-12-07', tvaRetenue: 0, serviceWithholding: 0,
    });
  });
  it('never opens on a negative amount', () => {
    expect(initialPaymentValues(-5, '2026-12-07').amount).toBe(0);
  });
});

describe('paymentFormError', () => {
  const limits = { balance: 100_000, vatAmount: 18_000 };

  it('accepts the whole balance', () => {
    expect(paymentFormError(base(), limits)).toBeNull();
  });
  it('accepts a part payment', () => {
    expect(paymentFormError(base({ amount: 40_000 }), limits)).toBeNull();
  });
  it.each([0, -1, 100_001, Number.NaN])('refuses the amount %s', amount => {
    expect(paymentFormError(base({ amount }), limits)).toBe(`Saisissez un montant entre 1 et ${fmt(100_000)} F CFA.`);
  });
  it('refuses a settled invoice', () => {
    expect(paymentFormError(base({ amount: 1 }), { balance: 0 })).toBe('Cette facture est déjà soldée.');
  });
  it('asks for a date', () => {
    expect(paymentFormError(base({ date: '' }), limits)).toBe('Saisissez la date du paiement.');
    expect(paymentFormError(base({ date: '2026-13-45' }), limits)).toBe('Saisissez la date du paiement.');
  });
  it('refuses a date in the future', () => {
    expect(paymentFormError(base({ date: '2026-12-08' }), { ...limits, today: '2026-12-07' })).toBe('La date ne peut pas être dans le futur.');
    expect(paymentFormError(base({ date: '2026-12-07' }), { ...limits, today: '2026-12-07' })).toBeNull();
    expect(paymentFormError(base({ date: '2026-11-28' }), { ...limits, today: '2026-12-07' })).toBeNull();
  });
  it('refuses withholdings above the amount paid', () => {
    expect(paymentFormError(base({ amount: 10_000, tvaRetenue: 5_400, serviceWithholding: 5_000 }), limits))
      .toBe('Les retenues dépassent le montant réglé.');
  });
  it('accepts withholdings equal to the amount paid', () => {
    expect(paymentFormError(base({ amount: 10_400, tvaRetenue: 5_400, serviceWithholding: 5_000 }), limits)).toBeNull();
  });
  it('refuses a VAT withholding above the invoice VAT', () => {
    expect(paymentFormError(base({ tvaRetenue: 18_001 }), limits)).toMatch(/^La retenue TVA dépasse la TVA de la facture/);
  });
  it('does not cap the VAT withholding when the VAT is unknown', () => {
    expect(paymentFormError(base({ tvaRetenue: 30_000 }), { balance: 100_000 })).toBeNull();
  });
  it('refuses a negative withholding', () => {
    expect(paymentFormError(base({ serviceWithholding: -1 }), limits)).toBe('Une retenue ne peut pas être négative.');
  });
});

describe('helpers', () => {
  it('suggests 30 % of the VAT, rounded', () => {
    expect(suggestedVatWithholding(18_000)).toBe(5_400);
    expect(suggestedVatWithholding(1_001)).toBe(300);
    expect(suggestedVatWithholding(-10)).toBe(0);
  });
  it('reads typed amounts', () => {
    expect(readAmount('1500')).toBe(1500);
    expect(readAmount('')).toBe(0);
    expect(readAmount('-3')).toBe(0);
    expect(readAmount('abc')).toBe(0);
  });
  it('computes what reaches the account', () => {
    expect(netReceived({ amount: 100_000, tvaRetenue: 5_400, serviceWithholding: 5_000 })).toBe(89_600);
  });
  it('falls back to the method name as reference', () => {
    expect(paymentRef({ method: 'momo', ref: '  ' })).toBe('Mobile Money');
    expect(paymentRef({ method: 'momo', ref: ' OM-123 ' })).toBe('OM-123');
  });
  it('has a label and a reference placeholder for every method', () => {
    for (const m of PAY_METHODS) {
      expect(PAY_METHOD_LABEL[m]).toBeTruthy();
      expect(PAY_REF_PLACEHOLDER[m]).toBeTruthy();
    }
  });
});
