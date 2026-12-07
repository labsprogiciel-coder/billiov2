// « Rapprocher » in place on the Paiements table: ticks a payment as found on
// the bank or Mobile Money statement (or takes that back), then shows a green
// line on its row for 8 s with « Annuler », which sets it back. While the line
// shows, the row keeps the place it had (`held`): it would otherwise jump to the
// other group at once.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import ConfirmRow from '@/components/ConfirmRow';
import { useApp } from '@/context/AppContext';
import { setPaymentReconciled } from '@/lib/api/payments';
import { reconcileConfirmSub, reconcileConfirmText } from '@/lib/payments-page';
import type { Payment } from '@/lib/schemas';

export const RECONCILE_FAILED = 'Le rapprochement n’a pas pu être enregistré. Réessayez.';

interface Line {
  key: number;
  /** The payment as it was before the action (keeps the row in its group) */
  before: Payment;
  /** True when the action ticked it as matched */
  reconciled: boolean;
  text: string;
  sub: string;
}

export interface ReconcileFlow {
  /** Ticks it (`true`) or takes the tick back (`false`). */
  toggle: (p: Payment, reconciled: boolean) => void;
  /** The payment being saved, if any. */
  busy: string | null;
  /** The payment as it was before, while its green line shows. */
  held: (paymentId: string) => Payment | undefined;
  confirming: (paymentId: string) => boolean;
  renderConfirm: (paymentId: string, opts?: { className?: string }) => ReactNode;
}

export function useReconcileFlow(describe: (p: Payment) => { clientName: string; invoiceRef?: string }): ReconcileFlow {
  const { orgId, setPayments, showToast } = useApp();
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);
  const describeRef = useRef(describe);
  useEffect(() => { describeRef.current = describe; });

  const save = useCallback(async (p: Payment, reconciled: boolean) => {
    const next = await setPaymentReconciled(orgId, p, reconciled);
    setPayments(prev => prev.map(x => x.id === next.id ? next : x));
  }, [orgId, setPayments]);

  const toggle = useCallback((p: Payment, reconciled: boolean) => {
    if (busy) return;
    setBusy(p.id);
    save(p, reconciled)
      .then(() => {
        const d = describeRef.current(p);
        const line: Line = {
          key: ++seq.current, before: p, reconciled,
          text: reconcileConfirmText(reconciled), sub: reconcileConfirmSub(p, d.clientName, d.invoiceRef),
        };
        setLines(prev => [line, ...prev.filter(l => l.before.id !== p.id)]);
      })
      .catch(err => {
        console.error('[setPaymentReconciled]', err);
        showToast(RECONCILE_FAILED, true);
      })
      .finally(() => setBusy(null));
  }, [busy, save, showToast]);

  const drop = useCallback((l: Line) => setLines(prev => prev.filter(x => x.key !== l.key)), []);

  const undo = useCallback(async (l: Line) => {
    try {
      await save(l.before, !l.reconciled);
    } catch (err) {
      console.error('[setPaymentReconciled] undo', err);
      throw new Error('Réessayez.');
    }
    drop(l);
  }, [save, drop]);

  const held = useCallback((id: string) => lines.find(l => l.before.id === id)?.before, [lines]);
  const confirming = useCallback((id: string) => lines.some(l => l.before.id === id), [lines]);

  const renderConfirm = useCallback((id: string, opts: { className?: string } = {}) => {
    const l = lines.find(x => x.before.id === id);
    if (!l) return null;
    return <ConfirmRow key={l.key} text={l.text} sub={l.sub} onUndo={() => undo(l)} onExpire={() => drop(l)} className={opts.className} />;
  }, [lines, undo, drop]);

  return { toggle, busy, held, confirming, renderConfirm };
}
