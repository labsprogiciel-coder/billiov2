import { invoiceRef } from '@/lib/invoice-number';
import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePermissions } from '@/lib/use-permissions';
import posthog from 'posthog-js';
import Icon from '@/components/Icon';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { SummaryStrip } from '@/components/DataTable';
import { useApp } from '@/context/AppContext';
import { fetchCreditNotes } from '@/lib/api/credit-notes';
import { todayISO } from '@/lib/invoice-status';
import { csvBlob } from '@/lib/csv';
import { downloadBlob } from '@/lib/download';
import { PAY_METHOD_LABEL } from '@/lib/payment-form';
import { paymentDialogInvoice } from '@/lib/payment-flow';
import { usePaymentFlow } from '@/lib/use-payment-flow';
import { PAID_OFF_SUB, paymentsStrip, toCollect, withHeld, type CollectItem } from '@/lib/payments-page';
import type { Payment, PayStatus, CreditNote } from '@/lib/schemas';
import Page from '@/components/Page';
import PaymentList from '@/components/sales/PaymentList';
import IncomingPayments from '@/components/sales/IncomingPayments';
import ToCollect from '@/components/sales/ToCollect';
import { paymentAuthor, reconcileStatus } from '@/lib/sales-tables';
import { useCommandIntent } from '@/lib/command-intent';

const STATUS_LABEL: Record<PayStatus, string> = {
  completed: 'Effectué',
  pending:   'En attente',
  failed:    'Échoué',
};

/**
 * Paiements (PRO-165, lot 2): what is still to encash first, then the payments
 * received online that wait for a person, then the payments table. « Encaisser »
 * opens the shared payment dialog, for one invoice or with a picker (header button).
 */
export default function PaymentsPage() {
  const { writable } = usePermissions();
  const navigate = useNavigate();
  const { invoices, payments, showToast, clientsMap, orgId, loading } = useApp();
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);
  // The org whose credit notes have been read (or failed to): the balances count them only after that
  const [creditNotesOrg, setCreditNotesOrg] = useState<string | null>(null);
  const creditNotesLoaded = !orgId || creditNotesOrg === orgId;
  const today = todayISO();

  useEffect(() => {
    if (!orgId) return;
    fetchCreditNotes(orgId).then(setCreditNotes)
      .catch(err => console.error('[fetchCreditNotes]', err))
      .finally(() => setCreditNotesOrg(orgId));
  }, [orgId]);

  const clientName = useCallback((code: string) => clientsMap[code]?.name ?? code, [clientsMap]);
  const strip = useMemo(() => paymentsStrip(invoices, payments, creditNotes, today), [invoices, payments, creditNotes, today]);
  const open = useMemo(() => toCollect(invoices, payments, creditNotes, today), [invoices, payments, creditNotes, today]);

  // A paid-off invoice leaves « À encaisser » at once: keep its row (`held`) while its green line shows
  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; });
  const [held, setHeld] = useState<Map<string, CollectItem>>(() => new Map());
  const release = (id: string) => setHeld(prev => {
    if (!prev.has(id)) return prev;
    const next = new Map(prev); next.delete(id); return next;
  });
  const pay = usePaymentFlow({
    style: 'encashed',
    sub: c => (c.balance > 0 ? undefined : PAID_OFF_SUB),
    onPaid: c => {
      posthog.capture('payment_recorded', { amount: c.amount, method: c.method, invoice_id: c.invoiceId });
      const it = openRef.current.find(x => x.invoice.id === c.invoiceId);
      if (it) setHeld(prev => new Map(prev).set(c.invoiceId, it));
    },
    onExpire: c => release(c.invoiceId),
    onUndone: c => release(c.invoiceId),
  });
  const items = useMemo(() => withHeld(open, held), [open, held]);
  // The row's lateness goes with it, so the dialog says the same « en retard de N j »;
  // the « Retenues » are read from the lines by the dialog (usePaymentFlow)
  const dialogInvoice = (it: CollectItem) => ({
    ...paymentDialogInvoice(it.invoice, { payments, clientName: clientName(it.invoice.client), creditNotes }),
    daysLate: it.daysLate,
  });
  const openPicker = () => pay.openPicker(open.map(dialogInvoice));

  // Payments point to the invoice's internal id; show its legal number
  const invRef = useMemo(() => {
    const byId = new Map(invoices.map(i => [i.id, invoiceRef(i)]));
    return (id: string) => byId.get(id) ?? id;
  }, [invoices]);

  // Relevé: the payments currently listed, as a CSV for Excel
  // The table filters itself and tells us what it lists
  const tableShown = useRef<Payment[]>([]);
  function exportStatement() {
    const listed = tableShown.current;
    if (listed.length === 0) { showToast('Aucun paiement à exporter.', true); return; }
    const rows = listed.map(p => [
      p.date, invRef(p.inv), clientName(p.client), PAY_METHOD_LABEL[p.method], p.ref, p.amount, STATUS_LABEL[p.status], paymentAuthor(p),
      reconcileStatus(p) === 'matched' ? 'Rapproché' : reconcileStatus(p) === 'to_match' ? 'À rapprocher' : '',
    ]);
    downloadBlob(
      csvBlob(['Date', 'Facture', 'Client', 'Méthode', 'Référence', 'Montant (F CFA)', 'Statut', 'Saisi par', 'Rapprochement'], rows),
      `releve-paiements-${todayISO()}.csv`,
    );
  }

  // From the command box (PRO-162)
  useCommandIntent(intent => {
    if (intent.command !== 'new-payment' || !writable) return false;
    if (open.length === 0) showToast('Aucune facture à encaisser.');
    else openPicker();
  }, !loading && creditNotesLoaded);

  if (loading) return <PageSkeleton title="Paiements" subtitle="Argent reçu sur vos factures" metrics={4} rows={6} />;

  return (
    <Page
      title="Paiements"
      subtitle="Argent reçu sur vos factures"
      actions={<>
        <button className="btn" onClick={exportStatement} title="Exporter les paiements affichés (CSV)">
          Relevé
        </button>
        {writable && (
          <button className="btn btn-primary" onClick={openPicker} disabled={open.length === 0} title={open.length === 0 ? 'Aucune facture à encaisser' : undefined}>
            <Icon name="plus" size={16} />
            Encaissement
          </button>
        )}
      </>}
    >
      <SummaryStrip items={strip} />
      <ToCollect
        items={items}
        open={open}
        pay={pay}
        onEncash={it => pay.open(dialogInvoice(it))}
        clientName={clientName}
        onOpen={id => navigate(`/invoices/${id}`)}
        writable={writable}
      />
      <IncomingPayments />
      <PaymentList onShownChange={rows => { tableShown.current = rows; }} />
      {pay.dialog}
    </Page>
  );
}
