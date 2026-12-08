// « Relancer » a sent quote without leaving the list (lot 3): the send dialog in
// reminder mode (the message the Devis page always prepared), the reminder
// logged in the activity once the user picks email or WhatsApp, and a green
// line « Relance préparée pour <client> » with « Fermer » (Billio sends nothing
// itself, so there is nothing to take back). As use-reminder-flow does for invoices.

import { useCallback, useRef, useState, type ReactNode } from 'react';
import ConfirmRow from '@/components/ConfirmRow';
import SendDocumentDialog, { type SendChannel } from '@/components/SendDocumentDialog';
import { useApp } from '@/context/AppContext';
import { createActivity } from '@/lib/api/activities';
import { quoteMessage } from '@/lib/document-messages';
import { reminderConfirmSub, reminderConfirmText } from '@/lib/payment-flow';
import { contactValue } from '@/lib/share-links';
import type { Activity } from '@/lib/schemas';

interface Confirmation { quoteId: string; text: string; sub: string; key: number }

export interface QuoteReminderFlow {
  open: (quoteId: string) => void;
  dialog: ReactNode;
  confirmation: (quoteId: string) => Confirmation | undefined;
  renderConfirm: (quoteId: string, opts?: { colSpan?: number; className?: string }) => ReactNode;
}

export function useQuoteReminder(opts: { onDownloadPdf?: (quoteId: string) => void } = {}): QuoteReminderFlow {
  const { quotes, clientsMap, orgSettings, orgId, setActivity, showToast } = useApp();
  const [current, setCurrent] = useState<string | null>(null);
  const [confs, setConfs] = useState<Confirmation[]>([]);
  const seq = useRef(0);

  const open = useCallback((quoteId: string) => setCurrent(quoteId), []);
  const expire = useCallback((key: number) => setConfs(prev => prev.filter(c => c.key !== key)), []);
  const confirmation = useCallback((quoteId: string) => confs.find(c => c.quoteId === quoteId), [confs]);
  const renderConfirm = useCallback((quoteId: string, o: { colSpan?: number; className?: string } = {}) => {
    const c = confs.find(x => x.quoteId === quoteId);
    return c ? <ConfirmRow key={c.key} text={c.text} sub={c.sub} onExpire={() => expire(c.key)} colSpan={o.colSpan} className={o.className} /> : null;
  }, [confs, expire]);

  const q = current ? quotes.find(x => x.id === current) : undefined;
  let dialog: ReactNode = null;
  if (q) {
    const cl = clientsMap[q.client];
    const clientName = cl?.name ?? q.client;
    const msg = quoteMessage('reminder', { quoteId: q.id, clientName, orgName: orgSettings.name, amount: q.amount, validUntil: q.valid });
    const sent = (channel: SendChannel) => {
      // Copying the text alone isn't a reminder yet
      if (channel === 'copy') return;
      const via = channel === 'email' ? 'par email' : 'par WhatsApp';
      const parts = [{ text: `Relance préparée ${via} pour le devis ` }, { text: q.id, bold: true as const }];
      const entry: Activity = { kind: 'sent', parts, time: "À l'instant" };
      setActivity(prev => [entry, ...prev]);
      createActivity(orgId, { kind: 'sent', parts }).catch(err => {
        console.error('[createActivity] failed:', err);
        setActivity(prev => prev.filter(a => a !== entry));
        showToast('L\'envoi n\'a pas pu être enregistré dans l\'historique.', true);
      });
      const key = ++seq.current;
      setConfs(prev => [{ quoteId: q.id, text: reminderConfirmText(clientName), sub: reminderConfirmSub(channel, q.id), key }, ...prev.filter(c => c.quoteId !== q.id)]);
      setCurrent(null);
    };
    const onDownloadPdf = opts.onDownloadPdf;
    dialog = (
      <SendDocumentDialog
        key={q.id}
        title={`Relancer ${clientName}`}
        recipientName={clientName}
        email={contactValue(cl?.email)}
        phone={contactValue(cl?.phone)}
        subject={msg.subject}
        message={msg.message}
        onSent={sent}
        onClose={() => setCurrent(null)}
        onDownloadPdf={onDownloadPdf ? () => onDownloadPdf(q.id) : undefined}
      />
    );
  }

  return { open, dialog, confirmation, renderConfirm };
}
