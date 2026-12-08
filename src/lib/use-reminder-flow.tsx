// « Relancer », the same everywhere, without leaving the page: opens the send
// dialog in reminder mode over it (the message the invoice page prepares, with
// the amount left to pay and the payment methods), logs the reminder in the
// activity once the user picks email or WhatsApp, and gives the caller a green
// line « Relance préparée pour <client> » for that invoice, with « Fermer »
// (nothing to take back: Billio sends nothing itself).
//
//   const remind = useReminderFlow();
//   <IconButton icon="send" label="Relancer" onClick={() => remind.open(inv.id)} />
//   {remind.confirmation(inv.id) ? remind.renderConfirm(inv.id, { colSpan: 7 }) : <tr>…</tr>}
//   {remind.dialog}

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import ConfirmRow from '@/components/ConfirmRow';
import SendDocumentDialog, { type SendChannel } from '@/components/SendDocumentDialog';
import { useApp } from '@/context/AppContext';
import { createActivity } from '@/lib/api/activities';
import { fetchCreditNotes } from '@/lib/api/credit-notes';
import { invoiceMessage } from '@/lib/document-messages';
import { invoiceBalance, daysOverdue } from '@/lib/invoice-status';
import { invoiceRef } from '@/lib/invoice-number';
import { contactValue } from '@/lib/share-links';
import { paymentMethodsNotReadyMessage, usePaymentMethods } from '@/lib/use-payment-methods';
import { reminderConfirmSub, reminderConfirmText, withCountdownHint, type ReminderConfirmation } from '@/lib/payment-flow';
import { UNDO_DELAY_MS } from '@/lib/use-undoable';
import type { Activity, Client } from '@/lib/schemas';

export type { ReminderConfirmation } from '@/lib/payment-flow';

export interface ReminderFlowOptions {
  /** « téléchargez-le » in the dialog: the invoice's PDF, if the page can make it. */
  onDownloadPdf?: (invoiceId: string) => void;
  /** After the reminder was handed to the email app or WhatsApp. */
  onSent?: (c: ReminderConfirmation) => void;
  /** The line's time is up, or « Fermer ». */
  onExpire?: (c: ReminderConfirmation) => void;
}

interface Open {
  invoiceId: string;
  ref: string;
  client: Pick<Client, 'name' | 'email' | 'phone'>;
  subject: string;
  message: string;
}

export interface ReminderFlow {
  /** Prepares the reminder of this invoice and opens the dialog. */
  open: (invoiceId: string) => void;
  close: () => void;
  isOpen: boolean;
  /** The invoice being prepared (amounts and credit notes load first). */
  preparing: string | null;
  dialog: ReactNode;
  confirmations: ReminderConfirmation[];
  confirmation: (invoiceId: string) => ReminderConfirmation | undefined;
  renderConfirm: (invoiceId: string, opts?: { colSpan?: number; className?: string; countdownHint?: boolean }) => ReactNode;
  dismiss: (invoiceId: string) => void;
}

export function useReminderFlow(options: ReminderFlowOptions = {}): ReminderFlow {
  const { orgId, orgSettings, invoices, payments, clientsMap, setActivity, showToast } = useApp();
  const { lines: methods, status: methodsStatus } = usePaymentMethods();
  const [current, setCurrent] = useState<Open | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [confs, setConfs] = useState<(ReminderConfirmation & { key: number })[]>([]);
  const seq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });

  const open = useCallback((invoiceId: string) => {
    if (preparing) return;
    const invoice = invoices.find(i => i.id === invoiceId);
    if (!invoice) return;
    if (methodsStatus !== 'ready') { showToast(paymentMethodsNotReadyMessage(methodsStatus), true); return; }
    const client: Pick<Client, 'name' | 'email' | 'phone'> = clientsMap[invoice.client] ?? { name: invoice.client };
    setPreparing(invoiceId);
    // The amount left to pay, credit notes included, as on the invoice page
    fetchCreditNotes(orgId, invoiceId)
      .then(notes => {
        if (!mounted.current) return;
        const amountDue = invoice.status === 'paid' ? 0 : invoiceBalance(invoice, payments, notes).balance;
        const ref = invoiceRef(invoice);
        const msg = invoiceMessage('reminder', {
          invoiceId: ref, clientName: client.name, orgName: orgSettings.name,
          amountDue, due: invoice.due, methods, overdueDays: daysOverdue(invoice.due),
        });
        setCurrent({
          invoiceId, ref,
          client: { name: client.name, email: client.email, phone: client.phone },
          subject: msg.subject, message: msg.message,
        });
      })
      .catch(err => {
        console.error('[fetchCreditNotes]', err);
        if (mounted.current) showToast('La relance n\'a pas pu être préparée. Réessayez.', true);
      })
      .finally(() => { if (mounted.current) setPreparing(null); });
  }, [preparing, invoices, payments, clientsMap, orgId, orgSettings.name, methods, methodsStatus, showToast]);

  const close = useCallback(() => setCurrent(null), []);

  // Logged once the user picks a channel; copying the text alone isn't a reminder yet
  const sent = useCallback((channel: SendChannel) => {
    if (channel === 'copy' || !current) return;
    const via = channel === 'email' ? 'par email' : 'par WhatsApp';
    const parts = [{ text: `Relance préparée ${via} pour ` }, { text: `#${current.ref}`, bold: true as const }];
    const entry: Activity = { kind: 'sent', parts, time: "À l'instant" };
    setActivity(prev => [entry, ...prev]);
    createActivity(orgId, { kind: 'sent', parts }).catch(err => {
      console.error('[createActivity] failed:', err);
      setActivity(prev => prev.filter(a => a !== entry));
      showToast('L\'envoi n\'a pas pu être enregistré dans l\'historique.', true);
    });
    const c: ReminderConfirmation = {
      invoiceId: current.invoiceId,
      clientName: current.client.name,
      text: reminderConfirmText(current.client.name),
      sub: reminderConfirmSub(channel, current.ref),
    };
    const key = ++seq.current;
    setConfs(prev => [{ ...c, key }, ...prev.filter(x => x.invoiceId !== c.invoiceId)]);
    setCurrent(null);
    latest.current.onSent?.(c);
  }, [current, orgId, setActivity, showToast]);

  const expire = useCallback((c: ReminderConfirmation & { key: number }) => {
    setConfs(prev => prev.filter(x => x.key !== c.key));
    latest.current.onExpire?.(c);
  }, []);

  const confirmation = useCallback((invoiceId: string) => confs.find(c => c.invoiceId === invoiceId), [confs]);

  // `countdownHint` adds « · la ligne disparaît dans 8 s » to the grey line (dashboard).
  const renderConfirm = useCallback((invoiceId: string, opts: { colSpan?: number; className?: string; countdownHint?: boolean } = {}) => {
    const c = confs.find(x => x.invoiceId === invoiceId);
    if (!c) return null;
    const sub = opts.countdownHint ? withCountdownHint(c.sub, UNDO_DELAY_MS) : c.sub;
    return <ConfirmRow key={c.key} text={c.text} sub={sub} onExpire={() => expire(c)} colSpan={opts.colSpan} className={opts.className} />;
  }, [confs, expire]);

  const dismiss = useCallback((invoiceId: string) => {
    const c = confs.find(x => x.invoiceId === invoiceId);
    if (c) expire(c);
  }, [confs, expire]);

  const onDownloadPdf = options.onDownloadPdf;
  const dialog = current && (
    <SendDocumentDialog
      key={current.invoiceId}
      title={`Relancer ${current.client.name}`}
      recipientName={current.client.name}
      email={contactValue(current.client.email)}
      phone={contactValue(current.client.phone)}
      subject={current.subject}
      message={current.message}
      onSent={sent}
      onClose={close}
      onDownloadPdf={onDownloadPdf ? () => onDownloadPdf(current.invoiceId) : undefined}
    />
  );

  return {
    open, close, isOpen: current !== null, preparing, dialog,
    confirmations: confs, confirmation, renderConfirm, dismiss,
  };
}
