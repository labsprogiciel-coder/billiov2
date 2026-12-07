// The payment dialog (« Encaisser ») as plain data: the methods it offers,
// the defaults it opens with, and the checks run before a payment is saved.
// Same rules as the old « Enregistrer un paiement » modal of the invoice page.

import { fmt } from '@/data';
import type { PayMethod } from '@/lib/schemas';

export const PAY_METHODS: PayMethod[] = ['cash', 'wire', 'momo', 'cheque', 'pispi'];

export const PAY_METHOD_LABEL: Record<PayMethod, string> = {
  cash:   'Espèces',
  wire:   'Virement',
  momo:   'Mobile Money',
  cheque: 'Chèque',
  pispi:  'PI-SPI',
};

export const PAY_REF_PLACEHOLDER: Record<PayMethod, string> = {
  cash:   'Reçu #0212',
  wire:   '#WV0000',
  momo:   'Réf MTN / Orange',
  cheque: 'CHQ-0001',
  pispi:  'ID de transaction PI-SPI',
};

/** Share of the VAT a public client keeps (retenue TVA). */
export const VAT_WITHHOLDING_RATE = 0.30;

export interface PaymentFormValues {
  method: PayMethod;
  /** In F CFA */
  amount: number;
  ref: string;
  /** YYYY-MM-DD */
  date: string;
  tvaRetenue: number;
  serviceWithholding: number;
}

export interface PaymentFormLimits {
  /** What is left to pay on the invoice */
  balance: number;
  /** The VAT on the invoice: the most the client can keep of it */
  vatAmount?: number;
  /** Today (YYYY-MM-DD): a payment can't be dated later */
  today?: string;
}

/** What the dialog opens with: the whole balance, cash, today. */
export function initialPaymentValues(balance: number, today: string): PaymentFormValues {
  return { method: 'cash', amount: Math.max(0, balance), ref: '', date: today, tvaRetenue: 0, serviceWithholding: 0 };
}

/** 30 % of the invoice's VAT, rounded to the franc. */
export function suggestedVatWithholding(vatAmount: number): number {
  return Math.round(Math.max(0, vatAmount) * VAT_WITHHOLDING_RATE);
}

/** A typed amount: a number ≥ 0 (empty or invalid reads as 0). */
export function readAmount(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

/** What actually reaches the account once the withholdings are kept. */
export function netReceived(v: Pick<PaymentFormValues, 'amount' | 'tvaRetenue' | 'serviceWithholding'>): number {
  return v.amount - v.tvaRetenue - v.serviceWithholding;
}

/** The reference saved with the payment: the typed one, else the method's name. */
export function paymentRef(v: Pick<PaymentFormValues, 'method' | 'ref'>): string {
  return v.ref.trim() || PAY_METHOD_LABEL[v.method];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Why the payment can't be saved yet, or null when it can. */
export function paymentFormError(v: PaymentFormValues, limits: PaymentFormLimits): string | null {
  const { balance, vatAmount, today } = limits;
  if (balance <= 0) return 'Cette facture est déjà soldée.';
  if (!(v.amount > 0) || v.amount > balance) return `Saisissez un montant entre 1 et ${fmt(balance)} F CFA.`;
  if (!ISO_DATE.test(v.date) || !Number.isFinite(Date.parse(v.date + 'T00:00:00Z'))) return 'Saisissez la date du paiement.';
  if (today !== undefined && v.date > today) return 'La date ne peut pas être dans le futur.';
  if (v.tvaRetenue < 0 || v.serviceWithholding < 0) return 'Une retenue ne peut pas être négative.';
  if (vatAmount !== undefined && v.tvaRetenue > Math.max(0, vatAmount)) return `La retenue TVA dépasse la TVA de la facture (${fmt(vatAmount)} F CFA).`;
  if (v.tvaRetenue + v.serviceWithholding > v.amount) return 'Les retenues dépassent le montant réglé.';
  return null;
}
