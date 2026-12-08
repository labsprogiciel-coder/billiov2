// « Encaisser », the same everywhere: opens the payment dialog over the page
// (for one invoice, or with a picker of open invoices), saves through
// settleInvoicePayment, updates the app's invoices and payments, then gives the
// caller a confirmation line per invoice to render in place of the row or card
// (a green ConfirmRow with « Annuler », 8 s). « Annuler » takes the payment back
// with undoInvoicePayment (and its journal entry, if one was written).
//
//   const pay = usePaymentFlow({ onExpire: c => … });
//   <IconButton icon="cash" label="Encaisser" onClick={() => pay.open(dialogInvoice)} />
//   {pay.confirmation(inv.id) ? pay.renderConfirm(inv.id, { colSpan: 7 }) : <tr>…</tr>}
//   {pay.dialog}

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ConfirmRow from '@/components/ConfirmRow';
import PaymentDialog, { type PaymentDialogInvoice, type PaymentDialogValues } from '@/components/PaymentDialog';
import { useApp } from '@/context/AppContext';
import { settleInvoicePayment, undoInvoicePayment } from '@/lib/api/payments';
import { fetchLineItems } from '@/lib/api/line-items';
import { paymentRef } from '@/lib/payment-form';
import {
  invoiceWithholding, paymentConfirmSub, paymentConfirmText, settleErrorMessage, undoErrorMessage,
  SETTLED_SUB, UNDO_ACCOUNTING_FAILED, type PaymentConfirmation, type PaymentConfirmStyle,
} from '@/lib/payment-flow';

export type { PaymentConfirmation } from '@/lib/payment-flow';

export interface PaymentFlowOptions {
  /** How the line words the payment (see paymentConfirmText); « recorded » by default. */
  style?: PaymentConfirmStyle;
  /**
   * The grey line under the confirmation. By default « La ligne rejoint « Réglé » dans 8 s »
   * once the invoice is settled, nothing otherwise. Replaced by a warning when the journal entry failed.
   */
  sub?: (c: Omit<PaymentConfirmation, 'text' | 'sub'>) => string | undefined;
  /** After a payment is saved and the app's data updated (e.g. read the ledger again). */
  onPaid?: (c: PaymentConfirmation) => void;
  /** After « Annuler » took it back and the app's data was updated. */
  onUndone?: (c: PaymentConfirmation) => void;
  /** The line's time is up (or it was dismissed): e.g. the row moves to « Réglé ». */
  onExpire?: (c: PaymentConfirmation) => void;
}

type DialogState = { invoice: PaymentDialogInvoice } | { invoices: PaymentDialogInvoice[] } | null;

export interface PaymentFlow {
  /** Opens the dialog for this invoice. */
  open: (invoice: PaymentDialogInvoice) => void;
  /** Opens the dialog with a « Facture » picker over these open invoices. */
  openPicker: (invoices: PaymentDialogInvoice[]) => void;
  close: () => void;
  isOpen: boolean;
  /** Render it once, anywhere in the page. */
  dialog: ReactNode;
  /** The lines showing, most recent first. */
  confirmations: PaymentConfirmation[];
  confirmation: (invoiceId: string) => PaymentConfirmation | undefined;
  /** The ConfirmRow of this invoice, or null: a <tr> with `colSpan`, else a block. */
  renderConfirm: (invoiceId: string, opts?: { colSpan?: number; className?: string }) => ReactNode;
  /** Removes a line now (as if its time was up). */
  dismiss: (invoiceId: string) => void;
}

export function usePaymentFlow(options: PaymentFlowOptions = {}): PaymentFlow {
  const { orgId, userLabel, invoices, setInvoices, setPayments, showToast, orgSettings, clientsMap } = useApp();
  const [dialogState, setDialogState] = useState<DialogState>(null);
  const [confs, setConfs] = useState<PaymentConfirmation[]>([]);
  // The latest options and app data, for callbacks that run after an await
  const latest = useRef({ options, invoices, orgSettings, clientsMap });
  useEffect(() => { latest.current = { options, invoices, orgSettings, clientsMap }; });

  /** Drops the line of this payment (not a newer one on the same invoice). */
  const drop = useCallback((c: PaymentConfirmation) => {
    setConfs(prev => prev.filter(x => x.paymentId !== c.paymentId));
  }, []);

  const submit = useCallback(async (values: PaymentDialogValues) => {
    const target = dialogState && ('invoice' in dialogState
      ? dialogState.invoice
      : dialogState.invoices.find(i => i.id === values.invoiceId));
    if (!target) throw new Error('Choisissez la facture à encaisser.');
    const res = await settleInvoicePayment(orgId, {
      invoiceId:          target.id,
      date:               values.date,
      method:             values.method,
      ref:                paymentRef(values),
      amount:             values.amount,
      clientName:         target.clientName,
      recordedBy:         userLabel,
      tvaRetenue:         values.tvaRetenue,
      serviceWithholding: values.serviceWithholding,
    }).catch((err: unknown) => {
      console.error('Payment recording failed:', err);
      throw new Error(settleErrorMessage(err));
    });

    const clientCode = res.payment.client || latest.current.invoices.find(i => i.id === target.id)?.client || '';
    setPayments(prev => prev.some(p => p.id === res.payment.id) ? prev : [{ ...res.payment, client: clientCode }, ...prev]);
    // Nothing left to pay: settled, whatever status came back (the pill and the Relancer badge follow)
    setInvoices(prev => prev.map(i => i.id === target.id ? { ...i, status: res.balance <= 0 ? 'paid' : res.invoiceStatus } : i));

    const base: Omit<PaymentConfirmation, 'text' | 'sub'> = {
      invoiceId:          target.id,
      invoiceRef:         target.ref,
      clientName:         target.clientName,
      paymentId:          res.payment.id,
      method:             values.method,
      amount:             values.amount,
      balance:            res.balance,
      accountingOk:       res.accountingOk,
      tvaRetenue:         values.tvaRetenue,
      serviceWithholding: values.serviceWithholding,
    };
    const { style, sub } = latest.current.options;
    const wanted = sub ? sub(base) : (res.balance > 0 ? undefined : SETTLED_SUB);
    const c: PaymentConfirmation = { ...base, text: paymentConfirmText(base, style), sub: paymentConfirmSub(res.accountingOk, wanted) };
    // One line per invoice: a new payment on it replaces the line
    setConfs(prev => [c, ...prev.filter(x => x.invoiceId !== c.invoiceId)]);
    setDialogState(null);
    latest.current.options.onPaid?.(c);
  }, [dialogState, orgId, userLabel, setInvoices, setPayments]);

  const undo = useCallback(async (c: PaymentConfirmation) => {
    let res;
    try {
      res = await undoInvoicePayment(orgId, {
        paymentId:          c.paymentId,
        invoiceId:          c.invoiceId,
        clientName:         c.clientName,
        entryPosted:        c.accountingOk,
        amount:             c.amount,
        tvaRetenue:         c.tvaRetenue,
        serviceWithholding: c.serviceWithholding,
      });
    } catch (err) {
      console.error('[undoInvoicePayment] failed:', err);
      throw new Error(undoErrorMessage(err));
    }
    setPayments(prev => prev.filter(p => p.id !== c.paymentId));
    setInvoices(prev => prev.map(i => i.id === c.invoiceId ? { ...i, status: res.invoiceStatus } : i));
    drop(c);
    // The line is gone by then: the books are the one thing left to say
    if (!res.accountingOk) showToast(UNDO_ACCOUNTING_FAILED, true);
    latest.current.options.onUndone?.(c);
  }, [orgId, setInvoices, setPayments, showToast, drop]);

  const expire = useCallback((c: PaymentConfirmation) => {
    drop(c);
    latest.current.options.onExpire?.(c);
  }, [drop]);

  // The dialog's « Retenues » for an invoice opened without them (lists, picker): read from its lines,
  // as on the invoice page, so the dialog is the same wherever it opens
  const loadWithholding = useCallback(async (invoiceId: string) => {
    const { invoices: all, orgSettings: org, clientsMap: clients } = latest.current;
    const inv = all.find(i => i.id === invoiceId);
    if (!inv || !orgId) return undefined;
    const lines = await fetchLineItems(orgId, { invoiceId });
    return invoiceWithholding(lines, { discountPct: inv.discountPct, taxRegime: org?.taxRegime, scenario: clients?.[inv.client]?.withholdingScenario });
  }, [orgId]);

  const close = useCallback(() => setDialogState(null), []);
  const open = useCallback((invoice: PaymentDialogInvoice) => setDialogState({ invoice }), []);
  const openPicker = useCallback((list: PaymentDialogInvoice[]) => setDialogState({ invoices: list }), []);

  const confirmation = useCallback((invoiceId: string) => confs.find(c => c.invoiceId === invoiceId), [confs]);

  const renderConfirm = useCallback((invoiceId: string, opts: { colSpan?: number; className?: string } = {}) => {
    const c = confs.find(x => x.invoiceId === invoiceId);
    if (!c) return null;
    return (
      <ConfirmRow
        key={c.paymentId}
        text={c.text}
        sub={c.sub}
        onUndo={() => undo(c)}
        onExpire={() => expire(c)}
        colSpan={opts.colSpan}
        className={opts.className}
      />
    );
  }, [confs, undo, expire]);

  const dismiss = useCallback((invoiceId: string) => {
    const c = confs.find(x => x.invoiceId === invoiceId);
    if (c) expire(c);
  }, [confs, expire]);

  const dialog = useMemo(() => {
    if (!dialogState) return null;
    return 'invoice' in dialogState
      ? <PaymentDialog key={dialogState.invoice.id} invoice={dialogState.invoice} onSubmit={submit} onClose={close} loadWithholding={loadWithholding} />
      : <PaymentDialog key="picker" invoices={dialogState.invoices} onSubmit={submit} onClose={close} loadWithholding={loadWithholding} />;
  }, [dialogState, submit, close, loadWithholding]);

  return {
    open, openPicker, close, isOpen: dialogState !== null, dialog,
    confirmations: confs, confirmation, renderConfirm, dismiss,
  };
}
