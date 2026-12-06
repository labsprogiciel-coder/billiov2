import { useState, useEffect, useId, useRef, type ReactNode } from 'react';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import { useOrgBranding } from '@/lib/use-branding';
import { documentImages } from '@/lib/api/branding';
import { canWrite, canDelete, canCredit } from '@/lib/permissions';
import posthog from 'posthog-js';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import Icon from '@/components/Icon';
import ConfirmModal from '@/components/ConfirmModal';
import SendDocumentDialog, { type SendChannel } from '@/components/SendDocumentDialog';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { useApp } from '@/context/AppContext';
import { removeInvoice, updateInvoice, claimOriginal } from '@/lib/api/invoices';
import { saveInvoiceDraft } from '@/lib/api/invoice-drafts';
import { originalOrCopy, partiesAtIssue } from '@/lib/invoice-copy';
import { invoiceRef, isIssuedLockedError } from '@/lib/invoice-number';
import { createActivity } from '@/lib/api/activities';
import { deleteInvoiceEntries, recordInvoiceIssuanceEntry } from '@/lib/api/accounting';
import { settleInvoicePayment } from '@/lib/api/payments';
import { updateQuote } from '@/lib/api/quotes';
import { invoiceBalance, daysOverdue, todayISO } from '@/lib/invoice-status';
import { paymentMethodsNotReadyMessage, usePaymentMethods } from '@/lib/use-payment-methods';
import { lineItemsError } from '@/lib/line-validation';
import { invoiceMessage } from '@/lib/document-messages';
import { contactValue } from '@/lib/share-links';
import { fetchLineItems } from '@/lib/api/line-items';
import { fetchCreditNotes } from '@/lib/api/credit-notes';
import { useComplianceGuard } from '@/lib/use-compliance-guard';
import { isInvoiceLimitError } from '@/lib/invoice-limit';
import { fmt, fmtDateLong, STATUS_LABEL } from '@/data';
import { renderInvoicePdf } from '@/lib/render-pdf';
import { paymentUrlForInvoice } from '@/lib/api/payment-links';
import { downloadBlob } from '@/lib/download';
import { getFiscalIdLabel } from '@/lib/ohada';
import { calculateServiceWithholding, SERVICE_WITHHOLDING_RATE_LABEL, SERVICE_WITHHOLDING_THRESHOLD } from '@/lib/tax-bf';
import type { Activity, CreditNote, LineItem, PayMethod, ServiceWithholdingScenario } from '@/lib/schemas';
import { splitDocument, taxSummary, vatRows } from '@/lib/tax-groups';
import { chargesVat, documentHasVat } from '@/lib/vat';
import Page from '@/components/Page';
import IssueStampDialog from '@/components/invoice/IssueStampDialog';
import InvoiceSide from '@/components/invoice/InvoiceSide';
import RichTextView from '@/components/RichTextView';
import MoreMenu from '@/components/MoreMenu';
import StatusPill from '@/components/sales/StatusPill';
import { paperBands } from '@/lib/invoice-template';
import { invoiceBadge, fmtDateTime } from '@/lib/invoice-view';
import { invoiceTotalMention } from '@/lib/amount-in-words';
import { formatCadastralRef } from '@/lib/cadastral';
import { serialsNote } from '@/lib/stock';
import { documentTerms } from '@/lib/invoice-editor';
import { clientTypeDef, clientTypeOf } from '@/lib/client-type';
import '@/lib/template-fonts';

/** The box of a modal dialog: focus kept inside, Escape closes, labelled by its title. */
function ModalBox({ initial, onClose, children }: {
  initial?: string;
  onClose: () => void;
  /** Gets the id to give the title */
  children: (titleId: string) => ReactNode;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, { onClose, initial });
  return (
    <div ref={ref} className="inv-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={e => e.stopPropagation()}>
      {children(titleId)}
    </div>
  );
}

const BillioLogoSvg = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M5.5 3.2h10.2c.6 0 1.1.2 1.5.6l3 3c.4.4.6.9.6 1.5v12c0 .7-.6 1.1-1.2.8l-1.6-.8-1.7.9c-.3.2-.7.2-1 0l-1.6-.9-1.7.9c-.3.2-.7.2-1 0l-1.6-.9-1.7.9c-.3.2-.7.2-1 0l-1.6-.9-1.6.8c-.6.3-1.3-.1-1.3-.8V4.7c0-.8.7-1.5 1.5-1.5z" fill="#fff" fillOpacity="0.96"/>
    <path d="M8 8.2h6M8 11.4h7M8 14.6h4" stroke="#185FA5" strokeWidth="1.6" strokeLinecap="round"/>
  </svg>
);

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { invoices, quotes, setQuotes, setInvoices, payments, setPayments, setActivity, showToast, clientsMap, orgSettings, invoiceTemplate, orgId, loading, userRole, userLabel, branding } = useApp();
  // The organisation's logo on the document (PRO-252)
  const { logo } = useOrgBranding();
  // The stamp question (PRO-252), when the organisation has a stamp
  const [stampAsk, setStampAsk] = useState(false);
  const writable = canWrite(userRole);
  // Credit notes: admins and accountants only (PRO-174)
  const credits = canCredit(userRole);
  const compliance = useComplianceGuard();
  const { lines: paymentMethods, status: paymentMethodsStatus, online } = usePaymentMethods();
  const paymentMethodsReady = paymentMethodsStatus === 'ready';
  const [sendKind, setSendKind] = useState<'send' | 'reminder' | null>(null);
  // The list and the create panel link here with { openSend: true } to open the send dialog
  const location = useLocation();
  const openSendRequested = (location.state as { openSend?: boolean } | null)?.openSend === true;
  const [busyAction, setBusyAction] = useState<'duplicate' | 'issue' | null>(null);
  const [lines, setLines] = useState<LineItem[]>([]);
  const [payDialog, setPayDialog] = useState(false);
  const [payMethod, setPayMethod] = useState<PayMethod>('cash');
  const [payRef, setPayRef] = useState('');
  const [tvaRetenue, setTvaRetenue] = useState(0);
  const [serviceWithholding, setServiceWithholding] = useState(0);
  const [payAmount, setPayAmount] = useState(0);
  const [paySaving, setPaySaving] = useState(false);
  const [linesError, setLinesError] = useState(false);
  const [linesLoading, setLinesLoading] = useState(true);

  // Edit panel state
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [creditNotes,  setCreditNotes]  = useState<CreditNote[]>([]);
  // Goes up once a posting to the books has finished, so the side panel reads the entries again
  const [ledgerTick, setLedgerTick] = useState(0);
  const bumpLedger = () => setLedgerTick(t => t + 1);

  useEffect(() => {
    if (!id || !orgId) return;
    let cancelled = false;
    setLinesError(false);
    setLinesLoading(true);
    fetchLineItems(orgId, { invoiceId: id })
      .then(l => { if (!cancelled) setLines(l); })
      .catch(err => { console.error('[fetchLineItems]', err); if (!cancelled) { setLines([]); setLinesError(true); } })
      .finally(() => { if (!cancelled) setLinesLoading(false); });
    return () => { cancelled = true; };
  }, [id, orgId]);

  useEffect(() => {
    if (id && orgId) fetchCreditNotes(orgId, id).then(setCreditNotes).catch(() => setCreditNotes([]));
  }, [id, orgId]);

  const requestedInvoiceStatus = invoices.find(i => i.id === id)?.status;
  useEffect(() => {
    // Wait for the payment methods: the prepared message lists them
    if (!openSendRequested || !requestedInvoiceStatus || paymentMethodsStatus === 'loading') return;
    if (paymentMethodsStatus === 'ready' && (requestedInvoiceStatus === 'pending' || requestedInvoiceStatus === 'overdue')) {
      setSendKind(requestedInvoiceStatus === 'overdue' ? 'reminder' : 'send');
    }
    // Clear the request so a refresh or back navigation doesn't reopen the dialog
    navigate(location.pathname, { replace: true, state: null });
  }, [openSendRequested, requestedInvoiceStatus, paymentMethodsStatus, navigate, location.pathname]);

  if (loading) return <PageSkeleton title="Facture" variant="document" rows={4} />;

  const invoice = invoices.find(i => i.id === id);
  if (!invoice) {
    return (
      <Page
        back={{ label: "Retour", onClick: () => navigate('/invoices') }}
        title="Facture introuvable"
        contentStyle={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-secondary)' }}
      >
          La facture #{id} n'existe pas.
      </Page>
    );
  }

  const client        = clientsMap[invoice.client] ?? { name: invoice.client, city: '—', av: 'av-a' };
  const clientWithholdingScenario = (client as { withholdingScenario?: ServiceWithholdingScenario }).withholdingScenario;
  const canInvoiceTVA = chargesVat(orgSettings.taxRegime);
  const discountPct   = invoice.discountPct ?? 0;
  // Totals per DGI tax group (PRO-138)
  const sums          = taxSummary(lines, discountPct, canInvoiceTVA);
  const { subtotal, discount: discountAmt, net: discountedSub, tax, total } = sums;
  const withVat       = taxSummary(lines, discountPct, true);
  const vatOnInvoice  = documentHasVat(invoice.amount, withVat.net, canInvoiceTVA, withVat.total);
  const isOverdue       = invoice.status === 'overdue';
  const { paid, credited, balance } = invoiceBalance(invoice, payments, creditNotes);
  // Invoices marked paid before payments were tracked per invoice have no payment rows
  const amountDue       = invoice.status === 'paid' ? 0 : balance;
  const creditable      = Math.max(0, invoice.amount - credited);

  // Sending happens from the user's own email/WhatsApp; log it once they pick a channel
  const handleSent = (channel: SendChannel) => {
    if (channel === 'copy' || !sendKind) return;
    // Opening the email app or WhatsApp doesn't mean the message went out
    const via = channel === 'email' ? 'par email' : 'par WhatsApp';
    const parts = sendKind === 'reminder'
      ? [{ text: `Relance préparée ${via} pour ` }, { text: `#${invoiceRef(invoice)}`, bold: true as const }]
      : [{ text: 'Facture ' }, { text: `#${invoiceRef(invoice)}`, bold: true as const }, { text: ` préparée ${via} pour ` }, { text: client.name, bold: true as const }];
    const entry: Activity = { kind: 'sent', parts, time: "À l'instant" };
    setActivity(prev => [entry, ...prev]);
    createActivity(orgId, { kind: 'sent', parts }).catch(err => {
      console.error('[createActivity] failed:', err);
      setActivity(prev => prev.filter(a => a !== entry));
      showToast('L\'envoi n\'a pas pu être enregistré dans l\'historique.', true);
    });
    setSendKind(null);
  };

  // A new draft with the same client, subject and lines, dated today
  const handleDuplicate = async () => {
    if (busyAction) return;
    if (linesLoading) return;
    if (linesError) { showToast('Les lignes de la facture n\'ont pas pu être chargées — rechargez la page avant de dupliquer.', true); return; }
    setBusyAction('duplicate');
    try {
      // Same payment term as the source (0 = due on issue); 14 days if its dates are unreadable
      const sourceTerm = Math.round((Date.parse(invoice.due) - Date.parse(invoice.issued)) / 86_400_000);
      const termDays = Number.isFinite(sourceTerm) ? Math.max(0, sourceTerm) : 14;
      const issued = todayISO();
      const due = new Date(Date.parse(issued + 'T00:00:00Z') + termDays * 86_400_000).toISOString().slice(0, 10);
      // The copy and its lines are created together (PRO-183). It belongs to whoever duplicates it
      // (set by the database, PRO-172), and names no unit: it sells other ones than its model
      const copy = await saveInvoiceDraft(orgId, {
        fields: { client: invoice.client, subject: invoice.subject, issued, due, discountPct, amount: total, notes: invoice.notes ?? null },
        lines: lines.map(l => ({ ...l, serials: undefined })),
      });
      const id = copy.id;
      setInvoices(prev => prev.some(i => i.id === id) ? prev : [copy, ...prev]);
      showToast(`Brouillon #${id} créé à partir de #${invoiceRef(invoice)}`);
      navigate(`/invoices/${id}`);
    } catch (err) {
      console.error('[handleDuplicate] failed:', err);
      showToast('Impossible de dupliquer la facture. Veuillez réessayer.', true);
    } finally {
      setBusyAction(null);
    }
  };

  // Issuing a draft: check the mandatory mentions first; handleIssue reports
  // its own problems (lines not loaded or invalid) without the check
  const requestIssue = () => {
    if (busyAction || linesLoading) return;
    if (linesError || lineItemsError(lines)) { void handleIssue(); return; }
    void compliance.guard(invoice.client, () => { if (branding.stampPath) setStampAsk(true); else void handleIssue(); }, { returnTo: `/invoices/${invoice.id}` });
  };

  // Draft → pending: the invoice becomes payable and gets its sales journal entry
  const handleIssue = async (stamped = false) => {
    if (busyAction) return;
    if (linesLoading) return;
    if (linesError) { showToast('Les lignes de la facture n\'ont pas pu être chargées — rechargez la page avant d\'émettre la facture.', true); return; }
    const linesProblem = lineItemsError(lines);
    if (linesProblem) { showToast(`${linesProblem} Modifiez la facture avant de l'émettre.`, true); return; }
    setBusyAction('issue');
    try {
      const { firstIssuedAt, number, issuedByName, issueSnapshot, stampPath } = await updateInvoice(orgId, invoice.id, { status: 'pending', amount: total, ...(stamped ? { stamped } : {}) });
      // Keep the database's legal number, first issue time (the Solo limit counts it; now in demo mode)
      // and the details it took at issue (the PDF prints those)
      setInvoices(prev => prev.map(i => i.id === invoice.id ? { ...i, status: 'pending' as const, amount: total, number: number ?? i.number, firstIssuedAt: firstIssuedAt ?? i.firstIssuedAt ?? new Date().toISOString(), issuedByName: issuedByName ?? i.issuedByName ?? userLabel, issueSnapshot: issueSnapshot ?? i.issueSnapshot, stampPath } : i));
      try {
        await recordInvoiceIssuanceEntry(orgId, { invoiceId: invoice.id, htAmount: discountedSub, tvaAmount: tax, date: invoice.issued, clientName: client.name });
        showToast(`Facture #${number ?? invoiceRef(invoice)} émise`);
      } catch (err) {
        console.error('[recordInvoiceIssuanceEntry] failed:', err);
        showToast(`Facture #${number ?? invoiceRef(invoice)} émise, mais l'écriture comptable de vente n'a pas pu être enregistrée. Signalez-le à votre comptable.`, true);
      }
      bumpLedger();
      setSendKind('send');
    } catch (err) {
      console.error('[handleIssue] failed:', err);
      if (isInvoiceLimitError(err)) { compliance.showLimit(); return; }
      showToast('Impossible d\'émettre la facture. Veuillez réessayer.', true);
    } finally {
      setBusyAction(null);
    }
  };
  const handleDownloadPDF = async () => {
    if (linesLoading) return;
    if (linesError) { showToast('Les lignes de la facture n\'ont pas pu être chargées — rechargez la page avant de télécharger le PDF.', true); return; }
    if (!paymentMethodsReady) { showToast(paymentMethodsNotReadyMessage(paymentMethodsStatus), true); return; }
    try {
      // An issued invoice: the first PDF is the original, every later one a « DUPLICATA » drawn as issued (PRO-144)
      const issued = invoice.status !== 'draft';
      const parties = issued ? partiesAtIssue(invoice, orgSettings, client) : { biz: orgSettings, client };
      const paymentUrl = await paymentUrlForInvoice(orgId, invoice, online);
      // Logo and the stamp frozen at issue (PRO-252)
      const images = await documentImages(branding.logoPath, issued ? invoice.stampPath : undefined);
      const blob = await originalOrCopy(invoice, () => claimOriginal(orgId, invoice.id, setInvoices), duplicate => renderInvoicePdf({
        ...images,
        template: invoiceTemplate,
        invoice,
        lines,
        client: parties.client,
        biz: parties.biz,
        duplicate,
        paymentTerms: documentTerms(invoice, orgSettings).payment,
        deliveryTerms: documentTerms(invoice, orgSettings).delivery,
        paymentMethods,
        paymentUrl,
      }));
      downloadBlob(blob, `facture-${invoiceRef(invoice).toLowerCase()}.pdf`);
      posthog.capture('invoice_pdf_downloaded', { invoice_id: invoice.id });
    } catch (err) {
      console.error('[handleDownloadPDF] failed:', err);
      showToast('Impossible de générer le PDF. Veuillez réessayer.', true);
    }
  };
  const handleDelete = () => setDeleteDialog(true);
  const handleConfirmDelete = async () => {
    try {
      await removeInvoice(orgId, invoice.id);
    } catch (err) {
      console.error('[removeInvoice] failed:', err);
      setDeleteDialog(false);
      showToast(isIssuedLockedError(err)
        ? 'Une facture émise ne peut pas être supprimée. Annulez-la avec un avoir.'
        : 'Erreur lors de la suppression de la facture. Veuillez réessayer.', true);
      return;
    }
    deleteInvoiceEntries(orgId, invoice.id).catch(err => console.error('[deleteInvoiceEntries] failed:', err));
    // A draft started from a quote (PRO-167): the quote can be invoiced again
    for (const q of quotes.filter(q => q.invoiceId === invoice.id && q.status !== 'invoiced')) {
      updateQuote(orgId, q.id, { invoiceId: null }, { onlyIfInvoiceId: invoice.id })
        .then(() => setQuotes(prev => prev.map(x => x.id === q.id && x.invoiceId === invoice.id ? { ...x, invoiceId: undefined } : x)))
        .catch(err => console.error('[updateQuote] unlink failed:', err));
    }
    setInvoices(prev => prev.filter(i => i.id !== invoice.id));
    showToast('Facture supprimée');
    navigate('/invoices');
  };

  // Credit notes are written in the credit note editor (PRO-168)
  const openAvoir = () => navigate(`/invoices/${invoice.id}/credit-note`);


  const REF_PLACEHOLDER: Record<PayMethod, string> = {
    cash: 'Reçu #0212',
    wire: '#WV0000',
    momo: 'Réf MTN / Orange',
    cheque: 'ch_3PXyZ...',
    pispi: 'ID de transaction PI-SPI',
  };
  const METHOD_LABEL: Record<PayMethod, string> = {
    cash:   'Cash',
    wire:   'Virement',
    momo:   'Mobile Money',
    cheque: 'Chèque',
    pispi:  'PI-SPI',
  };

  // Once a credit note was issued on it, its lines stay as credited (PRO-168): corrections go through credit notes
  // Only a draft is edited (in the editor); an issued invoice is corrected with a credit note (DGI)
  const canEdit = writable && invoice.status === 'draft';
  // Header and footer bands of the organisation's template (PRO-167), in the new look
  const pageBand = paperBands(invoiceTemplate);



  const handleConfirmPayment = async () => {
    if (paySaving) return;
    if (payAmount <= 0 || payAmount > balance) {
      showToast(`Saisissez un montant entre 1 et ${fmt(balance)} F CFA.`, true);
      return;
    }
    if (tvaRetenue + serviceWithholding > payAmount) {
      showToast('Les retenues dépassent le montant réglé.', true);
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    setPaySaving(true);
    try {
      const res = await settleInvoicePayment(orgId, {
        invoiceId:          invoice.id,
        date:               today,
        method:             payMethod,
        ref:                payRef.trim() || METHOD_LABEL[payMethod],
        amount:             payAmount,
        clientName:         client.name,
        recordedBy:         userLabel,
        tvaRetenue,
        serviceWithholding,
      });
      setPayments(prev => prev.some(p => p.id === res.payment.id) ? prev : [{ ...res.payment, client: res.payment.client || invoice.client }, ...prev]);
      setInvoices(prev => prev.map(i => i.id === invoice.id ? { ...i, status: res.invoiceStatus } : i));
      bumpLedger();
      setPayDialog(false);
      showToast(res.balance > 0
        ? `Paiement de ${fmt(payAmount)} F CFA enregistré — reste ${fmt(res.balance)} F CFA`
        : `Paiement ${METHOD_LABEL[payMethod]} de ${fmt(payAmount)} F CFA enregistré — facture soldée`);
      if (!res.accountingOk) showToast('Paiement enregistré, mais l\'écriture comptable a échoué. Vérifiez la comptabilité.', true);
    } catch (err) {
      console.error('Payment recording failed:', err);
      showToast(err instanceof Error ? err.message : 'Erreur lors de l\'enregistrement du paiement', true);
    } finally {
      setPaySaving(false);
    }
  };

  return (
    <>
    <Page
      back={{ label: "Retour aux factures", onClick: () => navigate('/invoices') }}
      title={<span className="iv-title"><span>Facture {invoice.status === 'draft' ? 'brouillon' : invoiceRef(invoice)}</span><StatusPill {...invoiceBadge(invoice, amountDue, paid)} /></span>}
      subtitle={(
        <span className="iv-sub">
          <span>{client.name}</span>
          <span>{invoice.status === 'draft' ? 'Pas encore émise' : <>Émise le {invoice.firstIssuedAt ? fmtDateTime(invoice.firstIssuedAt) : fmtDateLong(invoice.issued)}{invoice.issuedByName && <> par {invoice.issuedByName}</>}</>}</span>
          <span>Échéance {fmtDateLong(invoice.due)}</span>
          {invoice.ownerName && <span>Responsable {invoice.ownerName}</span>}
        </span>
      )}
      documentTitle={`Facture ${invoiceRef(invoice)}`}
      actions={<>
        <button className="btn" onClick={handleDownloadPDF} disabled={linesLoading || !paymentMethodsReady}>
          <Icon name="printer" ariaHidden /> PDF
        </button>
        {writable && invoice.status === 'draft' && (<>
          {canEdit && (
            <button className="btn" onClick={() => navigate(`/invoices/${invoice.id}/edit`)}>
              <Icon name="edit" ariaHidden /> Modifier
            </button>
          )}
          <button className="btn btn-primary" onClick={requestIssue} disabled={busyAction !== null || linesLoading || compliance.checking}>
            <Icon name="send" ariaHidden /> {busyAction === 'issue' ? 'Émission…' : 'Émettre la facture'}
          </button>
        </>)}
        {writable && (isOverdue || invoice.status === 'pending') && (
          <button className="btn" onClick={() => setSendKind(isOverdue ? 'reminder' : 'send')} disabled={!paymentMethodsReady}>
            <Icon name="send" ariaHidden /> {isOverdue ? 'Relancer' : 'Envoyer'}
          </button>
        )}
        {credits && invoice.status !== 'draft' && creditable > 0 && (
          <button className="btn" onClick={openAvoir}>
            <Icon name="file-minus" ariaHidden /> Créer un avoir
          </button>
        )}
        {writable && (isOverdue || invoice.status === 'pending') && (
          <button className="btn btn-primary" onClick={() => { setPayRef(''); setPayMethod('cash'); setTvaRetenue(0); setServiceWithholding(0); setPayAmount(balance); setPayDialog(true); }}>
            <Icon name="cash" ariaHidden /> Enregistrer un paiement
          </button>
        )}
        {writable && (
          <MoreMenu label="Autres actions" items={[
            { label: busyAction === 'duplicate' ? 'Duplication…' : 'Dupliquer', icon: 'copy', disabled: busyAction !== null || linesLoading, run: handleDuplicate },
            ...(invoice.status === 'draft' && canDelete(userRole) ? [{ label: 'Supprimer la facture', icon: 'trash', danger: true, run: handleDelete }] : []),
          ]} />
        )}
      </>}
    >
        <div className="detail-grid">

          {/* Invoice paper */}
          <div className={`paper${pageBand ? ' has-bands' : ''}`} style={pageBand ? { ['--band' as string]: pageBand } : undefined}>
            <div className="pp-top">
              <div className="pp-biz">
                {logo
                  ? <img className="pp-logo-img" src={logo} alt="Logo de l’entreprise" />
                  : <div className="pp-logo" aria-hidden="true"><BillioLogoSvg /></div>}
                <div>
                  <div className="pp-biz-name">{orgSettings.name || 'Mon entreprise'}</div>
                  <div className="pp-biz-meta">
                    {[orgSettings.address, orgSettings.city, orgSettings.country].filter(Boolean).join(', ')}
                    {(orgSettings.ifu || orgSettings.rccm) && (
                      <><br />{[orgSettings.ifu && `${getFiscalIdLabel(orgSettings.country)} ${orgSettings.ifu}`, orgSettings.rccm && `RCCM ${orgSettings.rccm}`].filter(Boolean).join(' · ')}</>
                    )}
                    {(orgSettings.taxRegime || orgSettings.divisionFiscale) && (
                      <><br />{[orgSettings.taxRegime && `${orgSettings.taxRegime}`, orgSettings.divisionFiscale && `${orgSettings.divisionFiscale}`].filter(Boolean).join(' · ')}</>
                    )}
                    {orgSettings.cadastralRef && (
                      <><br />Réf. cadastrale {formatCadastralRef(orgSettings.cadastralRef)}</>
                    )}
                    {(orgSettings.email || orgSettings.phone) && (
                      <><br />{[orgSettings.email, orgSettings.phone].filter(Boolean).join(' · ')}</>
                    )}
                  </div>
                </div>
              </div>
              <div className="pp-doc">
                <div className="pp-doc-title">Facture</div>
                <div className="pp-doc-num">#{invoiceRef(invoice)}</div>
                <div className={`pp-status st-${invoice.status}`}>{STATUS_LABEL[invoice.status]}</div>
              </div>
            </div>

            <div className="pp-parties">
              <div>
                <div className="pp-block-label">Facturé à</div>
                <div className="pp-client-name">{client.name}</div>
                {<div className="pp-client-meta">{clientTypeDef(clientTypeOf(client)).mention}</div>}
                <div className="pp-client-meta">{[client.city, client.country].filter(Boolean).join(', ')}</div>
                {(client.contact || client.email || client.phone) && (
                  <div className="pp-client-meta" style={{ marginTop: 2 }}>
                    {client.contact && <div>Contact : {client.contact}</div>}
                    {client.phone   && <div>Tél : {client.phone}</div>}
                    {client.email   && <div>Email : {client.email}</div>}
                  </div>
                )}
                {(client.ifu || client.rccm || client.taxRegime || client.fiscalDivision) && (
                  <div className="pp-compliance-ids">
                    {client.ifu            && <span>{getFiscalIdLabel(client.country)} {client.ifu}</span>}
                    {client.rccm           && <span>RCCM {client.rccm}</span>}
                    {client.taxRegime      && <span>{client.taxRegime}</span>}
                    {client.fiscalDivision && <span>{client.fiscalDivision}</span>}
                  </div>
                )}
              </div>
              <div>
                <div className="pp-block-label">Détails</div>
                <div className="pp-meta-grid">
                  <div className="k">Émis le</div>
                  <div className="v">{invoice.firstIssuedAt ? fmtDateTime(invoice.firstIssuedAt) : fmtDateLong(invoice.issued)}</div>
                  {invoice.issuedByName && (<>
                    <div className="k">Émise par</div>
                    <div className="v">{invoice.issuedByName}</div>
                  </>)}
                  <div className="k">Échéance</div>
                  <div className={`v${isOverdue ? ' due' : ''}`}>{fmtDateLong(invoice.due)}</div>
                  <div className="k">Paiement</div>
                  <div className="v">{documentTerms(invoice, orgSettings).payment}</div>
                  <div className="k">Livraison</div>
                  <div className="v">{documentTerms(invoice, orgSettings).delivery}</div>
                </div>
              </div>
            </div>

            <div className="pp-subject"><span className="pp-subject-label">Objet :</span>{invoice.subject}</div>

            {linesError && (
              <div role="alert" style={{ margin: '0 0 12px', padding: '10px 12px', borderRadius: 8, background: 'var(--status-late-tint)', color: 'var(--status-late)', fontSize: 13 }}>
                Impossible de charger les lignes de cette facture. Le détail et les totaux ci-dessous sont incomplets — rechargez la page.
              </div>
            )}
            <table className="li-table">
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Unité</th>
                  <th className="r">Qté</th>
                  <th className="r">Prix unitaire</th>
                  <th className="r">Montant</th>
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 ? (
                  <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--color-text-tertiary)', padding: '16px 0' }}>Aucune ligne</td></tr>
                ) : lines.map(li => (
                  <tr key={li.id}>
                    <td><div className="li-desc">{li.desc}</div>{li.detail && <div className="li-detail">{li.detail}</div>}{serialsNote(li) && <div className="li-units">{serialsNote(li)}</div>}</td>
                    <td style={{ color: 'var(--color-text-secondary)', fontSize: '12px' }}>{li.unit ?? 'unité'}</td>
                    <td className="r">{li.qty}</td>
                    <td className="r">{fmt(li.price)}</td>
                    <td className="r">{fmt(li.qty * li.price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="pp-totals">
              <div className="pp-totals-inner">
                <div className="tot-row"><span>Sous-total HT</span><span className="tv">{fmt(subtotal)} F CFA</span></div>
                {discountPct > 0 && (
                  <div className="tot-row"><span>Remise ({discountPct}%)</span><span className="tv" style={{ color: 'var(--color-text-secondary)' }}>−{fmt(discountAmt)} F CFA</span></div>
                )}
                {canInvoiceTVA && vatRows(sums.groups).map(r => <div key={r.key} className="tot-row"><span>{r.label}</span><span className="tv">{fmt(r.amount)} F CFA</span></div>)}
                {paid > 0 && (
                  <div className="tot-row"><span>Montant payé</span><span className="tv paid-amt">−{fmt(paid)} F CFA</span></div>
                )}
                {credited > 0 && (
                  <div className="tot-row"><span>Avoirs</span><span className="tv paid-amt">−{fmt(credited)} F CFA</span></div>
                )}
                <div className="tot-row grand"><span>Total dû</span><span className="tv">{invoice.status === 'draft' ? fmt(total) : fmt(amountDue)} F CFA</span></div>
              </div>
            </div>

            {(invoice.status === 'draft' ? total : invoice.amount) > 0 && (
              <p className="pp-words">{invoiceTotalMention(invoice.status === 'draft' ? total : invoice.amount)}</p>
            )}

            <div className="pp-pay">
              <div>
                <div className="pp-block-label">Modes de paiement</div>
                <div className="pp-pay-methods">
                  {paymentMethodsStatus === 'loading' ? (
                    <div className="pp-pm" style={{ color: 'var(--color-text-tertiary)' }}><span>Chargement…</span></div>
                  ) : paymentMethodsStatus === 'error' ? (
                    <div className="pp-pm" style={{ color: 'var(--color-text-tertiary)' }}><span>Modes de paiement indisponibles — rechargez la page.</span></div>
                  ) : paymentMethods.length > 0 ? paymentMethods.map(m => (
                    <div className="pp-pm" key={m.label}>
                      <Icon name={m.label === 'Virement bancaire' ? 'building-bank' : m.label === 'Espèces' ? 'cash' : 'device-mobile'} ariaHidden />
                      <span>{m.label} — <b>{m.value}</b></span>
                    </div>
                  )) : (
                    <div className="pp-pm" style={{ color: 'var(--color-text-tertiary)' }}>
                      <span>Aucun mode de paiement configuré — <button type="button" className="crumb-link" style={{ color: 'var(--brand)', textDecoration: 'underline' }} onClick={() => navigate('/settings')}>ajoutez-en dans Paramètres</button></span>
                    </div>
                  )}
                </div>
              </div>
              <div>
                <div className="pp-block-label">{invoice.notes ? 'Notes et conditions' : 'Notes'}</div>
                {invoice.notes
                  ? <RichTextView doc={invoice.notes} className="pp-note rich-text" />
                  : <div className="pp-note">
                      Merci pour votre confiance. Conditions de paiement : {documentTerms(invoice, orgSettings).payment}.
                    </div>}
              </div>
            </div>

              <div className="pp-mentions" aria-label="Mentions obligatoires">
                <div className="pp-block-label">Mentions obligatoires (DGI)</div>
                <ul>
                  <li>{invoice.status === 'draft'
                    ? 'Brouillon : la date, l’heure et l’opérateur seront fixés à l’émission'
                    : <>Émise le {invoice.firstIssuedAt ? fmtDateTime(invoice.firstIssuedAt) : fmtDateLong(invoice.issued)}{invoice.issuedByName ? ` par ${invoice.issuedByName}` : ''}</>}</li>
                  <li>{orgSettings.cadastralRef ? `Lieu de vente : réf. cadastrale ${formatCadastralRef(orgSettings.cadastralRef)}` : 'Référence cadastrale du lieu de vente : à renseigner dans Paramètres'}</li>
                  <li>Timbre fiscal (paiement en espèces) : barème à confirmer</li>
                </ul>
              </div>

            {/* The template's footer text, as the PDF prints it */}
            <div className="pp-foot">
              <span>{orgSettings.name || 'Mon entreprise'}</span>
              <span>{invoiceTemplate.footer.trim() || 'Facture générée via Billio'}</span>
            </div>
          </div>

            <InvoiceSide
              key={`${orgId}:${invoice.id}`}
              refreshKey={ledgerTick}
              invoice={invoice}
              total={invoice.status === 'draft' ? total : invoice.amount}
              paid={paid}
              credited={credited}
              amountDue={amountDue}
              creditNotes={creditNotes}
              client={{ code: invoice.client, name: client.name, contact: client.contact, email: client.email, phone: client.phone }}
              vatOnInvoice={vatOnInvoice}
              salesSplit={lines.length ? splitDocument(invoice.amount, lines, discountPct, vatOnInvoice) : undefined}
              showPaymentLink={online !== 'off' && (isOverdue || invoice.status === 'pending')}
            />

        </div>
    </Page>

    {sendKind && paymentMethodsReady && (() => {
      const msg = invoiceMessage(sendKind, {
        invoiceId: invoiceRef(invoice), clientName: client.name, orgName: orgSettings.name,
        amountDue, due: invoice.due, methods: paymentMethods,
        overdueDays: daysOverdue(invoice.due),
      });
      return (
        <SendDocumentDialog
          title={sendKind === 'reminder' ? `Relancer ${client.name}` : `Envoyer la facture #${invoiceRef(invoice)}`}
          recipientName={client.name}
          email={contactValue(client.email)}
          phone={contactValue(client.phone)}
          subject={msg.subject}
          message={msg.message}
          onSent={handleSent}
          onClose={() => setSendKind(null)}
          onDownloadPdf={handleDownloadPDF}
        />
      );
    })()}
    {payDialog && (
      <div className="inv-overlay" onClick={() => setPayDialog(false)}>
        <ModalBox initial='.inv-modal-body input[type="number"]' onClose={() => setPayDialog(false)}>{titleId => (<>
          <div className="inv-modal-head">
            <div className="inv-modal-title" id={titleId}>
              <Icon name="cash" size={16} ariaHidden />
              Enregistrer un paiement
            </div>
            <button className="btn btn-icon" onClick={() => setPayDialog(false)} aria-label="Fermer">
              <Icon name="x" size={16} ariaHidden />
            </button>
          </div>
          <div className="inv-modal-body">
            <div>
              <div className="form-label">Méthode de paiement</div>
              <div className="method-pick" style={{ gridTemplateColumns: '1fr 1fr 1fr 1fr' }}>
                {(['cash', 'wire', 'momo', 'cheque', 'pispi'] as PayMethod[]).map(m => (
                  <button
                    key={m}
                    type="button"
                    className={`mp-opt${payMethod === m ? ' active' : ''}`}
                    onClick={() => setPayMethod(m)}
                  >
                    <Icon name={m === 'cash' ? 'cash' : m === 'wire' ? 'building-bank' : m === 'momo' ? 'device-mobile' : 'writing'} size={18} ariaHidden />
                    <span>{METHOD_LABEL[m]}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">Montant réglé (reste à payer : {fmt(balance)} F CFA)</label>
              <input
                className="form-input"
                type="number"
                min={1}
                max={balance}
                value={payAmount || ''}
                placeholder="0"
                onChange={e => setPayAmount(Math.max(0, Number(e.target.value) || 0))}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Référence (optionnel)</label>
              <input
                className="form-input"
                type="text"
                value={payRef}
                onChange={e => setPayRef(e.target.value)}
                placeholder={REF_PLACEHOLDER[payMethod]}
              />
            </div>
            {canInvoiceTVA && (
              <div className="form-group">
                <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Retenue TVA (30 % = {fmt(Math.round(tax * 0.30))} F)</span>
                  <button
                    type="button"
                    style={{ fontSize: 11, color: 'var(--brand)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                    onClick={() => setTvaRetenue(Math.round(tax * 0.30))}
                  >
                    Appliquer 30 %
                  </button>
                </label>
                <input
                  className="form-input"
                  type="number"
                  min={0}
                  max={tax}
                  value={tvaRetenue || ''}
                  placeholder="0"
                  onChange={e => setTvaRetenue(Math.max(0, Math.min(tax, Number(e.target.value) || 0)))}
                />
              </div>
            )}
            <div className="form-group" style={{ marginBottom: 0 }}>
              {(() => {
                const suggested = clientWithholdingScenario
                  ? calculateServiceWithholding(discountedSub, clientWithholdingScenario)
                  : null;
                const belowThreshold = discountedSub < SERVICE_WITHHOLDING_THRESHOLD;
                const RATE_LABEL: Record<string, string> = SERVICE_WITHHOLDING_RATE_LABEL;
                return (<>
                  <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>Retenue à la source services (Art.207/212)</span>
                    {suggested !== null && !belowThreshold && (
                      <button
                        type="button"
                        style={{ fontSize: 11, color: 'var(--brand)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                        onClick={() => setServiceWithholding(suggested)}
                      >
                        Appliquer {RATE_LABEL[clientWithholdingScenario!]} ({fmt(suggested)} F)
                      </button>
                    )}
                  </label>
                  {belowThreshold ? (
                    <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', padding: '6px 0' }}>
                      Montant HT sous le seuil de {fmt(SERVICE_WITHHOLDING_THRESHOLD)} F — pas de retenue requise (Art.208.3)
                    </div>
                  ) : (
                    <input
                      className="form-input"
                      type="number"
                      min={0}
                      value={serviceWithholding || ''}
                      placeholder={suggested !== null ? `Suggéré : ${fmt(suggested)} F` : '0'}
                      onChange={e => setServiceWithholding(Math.max(0, Number(e.target.value) || 0))}
                    />
                  )}
                </>);
              })()}
            </div>
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div>Montant réglé : <b>{fmt(payAmount)} F CFA</b>{payAmount < balance && <> · reste ensuite {fmt(balance - payAmount)} F CFA</>}</div>
              {(tvaRetenue > 0 || serviceWithholding > 0) && (<>
                {tvaRetenue > 0       && <div style={{ color: 'var(--pos)' }}>TVA retenue (4449) : −{fmt(tvaRetenue)} F</div>}
                {serviceWithholding > 0 && <div style={{ color: 'var(--status-partial)' }}>Ret. services (4091) : −{fmt(serviceWithholding)} F</div>}
                <div style={{ fontWeight: 700 }}>Vous recevrez : {fmt(payAmount - tvaRetenue - serviceWithholding)} F CFA</div>
              </>)}
            </div>
          </div>
          <div className="inv-modal-foot">
            <button className="btn" onClick={() => setPayDialog(false)}>Annuler</button>
            <button className="btn btn-primary" onClick={handleConfirmPayment} disabled={paySaving}>
              <Icon name="check" size={14} ariaHidden /> {paySaving ? 'Enregistrement…' : 'Confirmer'}
            </button>
          </div>
        </>)}</ModalBox>
      </div>
    )}
      {deleteDialog && (
        <ConfirmModal
          title="Supprimer la facture"
          body={`Supprimer la facture #${invoiceRef(invoice)} ? Cette action est irréversible et effacera également les écritures comptables associées.`}
          confirmLabel="Supprimer la facture"
          onConfirm={handleConfirmDelete}
          onClose={() => setDeleteDialog(false)}
        />
      )}

      {compliance.dialog}
      {stampAsk && (
        <IssueStampDialog kind="facture" stampPath={branding.stampPath} client={client.name} amount={`${fmt(total)} F CFA`} issuer={userLabel}
          onClose={() => setStampAsk(false)}
          onConfirm={stamped => { setStampAsk(false); void handleIssue(stamped); }} />
      )}
    </>
  );
}
