// « Rapprocher » a payment received online, in place (dashboard « Ça vous attend », Paiements « Reçus en ligne »):
// always opens SettleIncomingDialog, where the user picks the invoice it settles. Nothing is suggested nor picked
// for them, not even the invoice Paygate tied it to (« sans suggestion automatique »): Paygate left it « À vérifier »
// because that invoice could not take it, and booking it there in one click could pay it twice. Saves through
// settleIncomingPayment, updates the app's invoices and payments, then gives the caller a green line per payment
// (ConfirmRow, « Annuler », 8 s): « 450 000 F rapproché · FAC-2026-0044 » / « Facture passée en « Payée » ».
// « Annuler » takes it back with undoIncomingSettlement (and its journal entry). A refusal that means the row on
// screen is out of date (settled by someone else, gone, not this user's) closes the dialog, says why and calls
// onStale so the caller drops the row.
//
//   const settle = useIncomingSettleFlow({ creditNotes, onExpire: c => …, onStale: id => … });
//   settle.open(payment)
//   settle.renderConfirm(payment.id) ?? <row…>
//   {settle.dialog}

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ConfirmRow from '@/components/ConfirmRow';
import SettleIncomingDialog, { type SettleCandidate } from '@/components/dashboard/SettleIncomingDialog';
import { useApp } from '@/context/AppContext';
import { isStaleIncoming, settleIncomingPayment, undoIncomingSettlement, type IncomingPayment } from '@/lib/api/incoming-payments';
import { invoiceBalance } from '@/lib/invoice-status';
import { invoiceRef } from '@/lib/invoice-number';
import {
  incomingSettledSub, incomingSettledText, paymentConfirmSub, settleErrorMessage, undoErrorMessage, withCountdownHint,
  UNDO_ACCOUNTING_FAILED,
} from '@/lib/payment-flow';
import { UNDO_DELAY_MS } from '@/lib/use-undoable';
import type { CreditNote, Invoice } from '@/lib/schemas';

/** The payment to settle, as « Ça vous attend » has it. */
export type IncomingToSettle = Pick<IncomingPayment, 'id' | 'amount' | 'invoiceId' | 'receivedAt'>;

export interface IncomingSettleConfirmation {
  incomingId:   string;
  invoiceId:    string;
  invoiceRef:   string;
  clientName:   string;
  paymentId:    string;
  amount:       number;
  /** The invoice's status and what was left to pay before, put back by « Annuler » */
  statusBefore:  Invoice['status'];
  balanceBefore: number;
  balance:      number;
  accountingOk: boolean;
  text:         string;
  sub?:         string;
}

export interface IncomingSettleOptions {
  /** For invoice balances (they are not kept in AppContext). */
  creditNotes?: Pick<CreditNote, 'invoiceId' | 'amount'>[];
  onSettled?: (c: IncomingSettleConfirmation) => void;
  onUndone?: (c: IncomingSettleConfirmation) => void;
  /** The line's time is up: the payment leaves the list. */
  onExpire?: (c: IncomingSettleConfirmation) => void;
  /** The row was refused as out of date (already matched, gone, not settleable here, a colleague's): drop or reload it. */
  onStale?: (incomingId: string) => void;
}

export interface IncomingSettleFlow {
  open: (p: IncomingToSettle) => void;
  dialog: ReactNode;
  confirmation: (incomingId: string) => IncomingSettleConfirmation | undefined;
  /** The ConfirmRow of this payment, or null (with « · la ligne disparaît dans 8 s »); a table row with `colSpan`. */
  renderConfirm: (incomingId: string, opts?: { colSpan?: number }) => ReactNode;
}

const OPEN: Invoice['status'][] = ['pending', 'overdue'];

export function useIncomingSettleFlow(options: IncomingSettleOptions = {}): IncomingSettleFlow {
  const { orgId, userLabel, invoices, payments, clientsMap, setInvoices, setPayments, showToast } = useApp();
  const [picking, setPicking] = useState<IncomingToSettle | null>(null);
  const [confs, setConfs] = useState<IncomingSettleConfirmation[]>([]);
  const latest = useRef({ options, invoices, payments, clientsMap });
  useEffect(() => { latest.current = { options, invoices, payments, clientsMap }; });
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const clientName = useCallback((code: string) => latest.current.clientsMap[code]?.name ?? code, []);
  const balanceOf = useCallback((inv: Invoice) => invoiceBalance(inv, latest.current.payments, latest.current.options.creditNotes).balance, []);

  /**
   * Settles it on this invoice; a refusal is thrown (the dialog shows it) in French. A refusal for an out-of-date
   * row closes the dialog instead, says why and tells the caller (onStale).
   */
  const settle = useCallback(async (p: IncomingToSettle, inv: Invoice) => {
    const balanceBefore = balanceOf(inv);
    const name = clientName(inv.client);
    let res;
    try {
      res = await settleIncomingPayment(orgId, {
        incomingId: p.id, invoiceId: inv.id, clientName: name, recordedBy: userLabel,
        amount: p.amount, receivedAt: p.receivedAt, balanceBefore,
      });
    } catch (err) {
      console.error('[settleIncomingPayment] failed:', err);
      if (isStaleIncoming(err)) {
        if (mounted.current) setPicking(null);
        showToast(settleErrorMessage(err), true);
        latest.current.options.onStale?.(p.id);
        return;
      }
      throw new Error(settleErrorMessage(err));
    }
    setPayments(prev => prev.some(x => x.id === res.payment.id) ? prev : [{ ...res.payment, client: res.payment.client || inv.client }, ...prev]);
    setInvoices(prev => prev.map(i => i.id === inv.id ? { ...i, status: res.balance <= 0 ? 'paid' : res.invoiceStatus } : i));
    const ref = invoiceRef(inv);
    const c: IncomingSettleConfirmation = {
      incomingId: p.id, invoiceId: inv.id, invoiceRef: ref, clientName: name, paymentId: res.payment.id,
      amount: res.payment.amount, statusBefore: inv.status, balanceBefore, balance: res.balance, accountingOk: res.accountingOk,
      text: incomingSettledText(res.payment.amount, ref),
      sub: paymentConfirmSub(res.accountingOk, incomingSettledSub(res.balance)),
    };
    setConfs(prev => [c, ...prev.filter(x => x.incomingId !== p.id)]);
    latest.current.options.onSettled?.(c);
    if (mounted.current) setPicking(null);
  }, [orgId, userLabel, setInvoices, setPayments, showToast, balanceOf, clientName]);

  // Always the dialog: the user picks the invoice, nothing is chosen for them
  const open = useCallback((p: IncomingToSettle) => { setPicking(p); }, []);

  const undo = useCallback(async (c: IncomingSettleConfirmation) => {
    let res;
    try {
      res = await undoIncomingSettlement(orgId, {
        incomingId: c.incomingId, invoiceId: c.invoiceId, clientName: c.clientName, entryPosted: c.accountingOk,
        balanceBefore: c.balanceBefore,
      });
    } catch (err) {
      console.error('[undoIncomingSettlement] failed:', err);
      throw new Error(undoErrorMessage(err));
    }
    setPayments(prev => prev.filter(x => x.id !== c.paymentId));
    // The database keeps 'pending' for an open invoice; an overdue one stays shown overdue
    setInvoices(prev => prev.map(i => i.id === c.invoiceId
      ? { ...i, status: res.invoiceStatus === 'pending' && OPEN.includes(c.statusBefore) ? c.statusBefore : res.invoiceStatus } : i));
    setConfs(prev => prev.filter(x => x.paymentId !== c.paymentId));
    if (!res.accountingOk) showToast(UNDO_ACCOUNTING_FAILED, true);
    latest.current.options.onUndone?.(c);
  }, [orgId, setInvoices, setPayments, showToast]);

  const expire = useCallback((c: IncomingSettleConfirmation) => {
    setConfs(prev => prev.filter(x => x.paymentId !== c.paymentId));
    latest.current.options.onExpire?.(c);
  }, []);

  const confirmation = useCallback((id: string) => confs.find(c => c.incomingId === id), [confs]);

  const renderConfirm = useCallback((id: string, opts: { colSpan?: number } = {}) => {
    const c = confs.find(x => x.incomingId === id);
    if (!c) return null;
    return (
      <ConfirmRow
        key={c.paymentId}
        colSpan={opts.colSpan}
        text={c.text}
        sub={c.sub ? withCountdownHint(c.sub, UNDO_DELAY_MS) : undefined}
        onUndo={() => undo(c)}
        onExpire={() => expire(c)}
      />
    );
  }, [confs, undo, expire]);

  // Open invoices, issued only (drafts are never listed: nothing is numbered here), latest first
  const candidates = useMemo<SettleCandidate[]>(() => {
    if (!picking) return [];
    return invoices
      .filter(i => OPEN.includes(i.status))
      .sort((a, b) => b.issued.localeCompare(a.issued))
      .map(i => ({ id: i.id, ref: invoiceRef(i), clientName: clientsMap[i.client]?.name ?? i.client, balance: invoiceBalance(i, payments, options.creditNotes).balance }))
      .filter(c => c.balance > 0);
  }, [picking, invoices, payments, clientsMap, options.creditNotes]);

  const dialog = useMemo(() => {
    if (!picking) return null;
    return (
      <SettleIncomingDialog
        key={picking.id}
        amount={picking.amount}
        receivedAt={picking.receivedAt}
        invoices={candidates}
        onClose={() => setPicking(null)}
        onSubmit={async invoiceId => {
          const inv = latest.current.invoices.find(i => i.id === invoiceId);
          if (!inv) throw new Error('Cette facture est introuvable.');
          await settle(picking, inv);
        }}
      />
    );
  }, [picking, candidates, settle]);

  return { open, dialog, confirmation, renderConfirm };
}
