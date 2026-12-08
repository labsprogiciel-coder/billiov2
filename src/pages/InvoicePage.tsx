import { useState, useEffect } from 'react';
import { useOrgBranding } from '@/lib/use-branding';
import { documentImages } from '@/lib/api/branding';
import { canWrite, canDelete, canCredit } from '@/lib/permissions';
import posthog from 'posthog-js';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import Icon from '@/components/Icon';
import ConfirmRow from '@/components/ConfirmRow';
import IconBar, { IconButton } from '@/components/IconBar';
import type { PaymentDialogInvoice } from '@/components/PaymentDialog';
import SendDocumentDialog, { type SendChannel } from '@/components/SendDocumentDialog';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { useApp } from '@/context/AppContext';
import { trashInvoiceDraft, updateInvoice, claimOriginal } from '@/lib/api/invoices';
import { saveInvoiceDraft } from '@/lib/api/invoice-drafts';
import { originalOrCopy, partiesAtIssue } from '@/lib/invoice-copy';
import { invoiceRef } from '@/lib/invoice-number';
import { duplicatedLine, issuedLine, trashRefusal } from '@/lib/invoice-trash';
import { createActivity } from '@/lib/api/activities';
import { recordInvoiceIssuanceEntry } from '@/lib/api/accounting';
import { usePaymentFlow } from '@/lib/use-payment-flow';
import { invoiceWithholding, paymentOutcomeSub, reminderConfirmSub, reminderConfirmText, type ReminderChannel } from '@/lib/payment-flow';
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
import type { Activity, CreditNote, Invoice, LineItem, ServiceWithholdingScenario } from '@/lib/schemas';
import { splitDocument, taxSummary, vatRows } from '@/lib/tax-groups';
import { chargesVat, documentHasVat } from '@/lib/vat';
import Page from '@/components/Page';
import IssueStampDialog from '@/components/invoice/IssueStampDialog';
import InvoiceSide from '@/components/invoice/InvoiceSide';
import RichTextView from '@/components/RichTextView';
import MoreMenu from '@/components/MoreMenu';
import { paperBands } from '@/lib/invoice-template';
import { fmtDateTime } from '@/lib/invoice-view';
import { invoiceTotalMention } from '@/lib/amount-in-words';
import { formatCadastralRef } from '@/lib/cadastral';
import { serialsNote } from '@/lib/stock';
import { documentTerms } from '@/lib/invoice-editor';
import { clientTypeDef, clientTypeOf } from '@/lib/client-type';
import '@/lib/template-fonts';

/** « 25/11 »: the short date of the page header. */
const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

const BillioLogoSvg = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M5.5 3.2h10.2c.6 0 1.1.2 1.5.6l3 3c.4.4.6.9.6 1.5v12c0 .7-.6 1.1-1.2.8l-1.6-.8-1.7.9c-.3.2-.7.2-1 0l-1.6-.9-1.7.9c-.3.2-.7.2-1 0l-1.6-.9-1.7.9c-.3.2-.7.2-1 0l-1.6-.9-1.6.8c-.6.3-1.3-.1-1.3-.8V4.7c0-.8.7-1.5 1.5-1.5z" fill="#fff" fillOpacity="0.96"/>
    <path d="M8 8.2h6M8 11.4h7M8 14.6h4" stroke="#185FA5" strokeWidth="1.6" strokeLinecap="round"/>
  </svg>
);

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { invoices, setInvoices, payments, setActivity, showToast, clientsMap, orgSettings, invoiceTemplate, orgId, loading, userRole, userLabel, branding } = useApp();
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
  const [busyAction, setBusyAction] = useState<'duplicate' | 'issue' | 'delete' | null>(null);
  const [lines, setLines] = useState<LineItem[]>([]);
  const [linesError, setLinesError] = useState(false);
  const [linesLoading, setLinesLoading] = useState(true);

  const [creditNotes,  setCreditNotes]  = useState<CreditNote[]>([]);
  // Goes up once a posting to the books has finished, so the side panel reads the entries again
  const [ledgerTick, setLedgerTick] = useState(0);
  const bumpLedger = () => setLedgerTick(t => t + 1);
  // « Encaisser »: the shared payment dialog, then a green line with « Annuler »
  // in the Règlement card instead of a toast; the books are read again either way
  const pay = usePaymentFlow({ style: 'short', sub: c => paymentOutcomeSub(c), onPaid: bumpLedger, onUndone: bumpLedger });
  // The reminder just handed to the email app or WhatsApp, shown in « À faire » (no undo: nothing was sent by Billio)
  const [reminded, setReminded] = useState<{ key: number; invoiceId: string; channel: ReminderChannel } | null>(null);
  // The draft « Dupliquer » just made, shown on its own page in « À faire » with « Annuler » (puts it in the trash)
  const [duplicated, setDuplicated] = useState<{ key: number; copy: Invoice; sourceId: string; sourceRef: string } | null>(null);
  // The invoice just issued: a green line without « Annuler » (its legal number can't be taken back)
  const [issued, setIssued] = useState<{ key: number; invoiceId: string; number: string } | null>(null);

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
    if (sendKind === 'reminder') setReminded({ key: Date.now(), invoiceId: invoice.id, channel });
    setSendKind(null);
  };

  // The send dialog needs the payment methods (the message lists them)
  const openSend = (kind: 'send' | 'reminder') => {
    if (!paymentMethodsReady) { showToast(paymentMethodsNotReadyMessage(paymentMethodsStatus), true); return; }
    setSendKind(kind);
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
      // No toast: the copy's page says it in « À faire », with « Annuler »
      setDuplicated({ key: Date.now(), copy, sourceId: invoice.id, sourceRef: invoiceRef(invoice) });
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
      // No toast: a green line in « À faire », without « Annuler »
      setIssued({ key: Date.now(), invoiceId: invoice.id, number: number ?? invoiceRef(invoice) });
      // A copy just made and now issued can no longer be taken back
      setDuplicated(null);
      try {
        await recordInvoiceIssuanceEntry(orgId, { invoiceId: invoice.id, htAmount: discountedSub, tvaAmount: tax, date: invoice.issued, clientName: client.name });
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
  // « Supprimer la facture » (a draft): no « Êtes-vous sûr ? » window. The draft goes to the trash
  // (its lines, quote link and documents with it; it has no number and no entry) and the list shows
  // its row as a green line with « Annuler » for 8 s (InvoiceList, `trashed`).
  const handleDelete = async () => {
    if (busyAction) return;
    setBusyAction('delete');
    try {
      await trashInvoiceDraft(orgId, invoice);
    } catch (err) {
      console.error('[trashInvoiceDraft] failed:', err);
      showToast(trashRefusal(err), true);
      setBusyAction(null);
      return;
    }
    setInvoices(prev => prev.filter(i => i.id !== invoice.id));
    navigate('/invoices', { state: { trashedDraft: invoice } });
  };

  // « Annuler » on the copy just made: it goes to the trash (its creator may, for 10 minutes) and
  // the page goes back to the invoice it was copied from
  const undoDuplicate = async (d: NonNullable<typeof duplicated>) => {
    try {
      await trashInvoiceDraft(orgId, d.copy);
    } catch (err) {
      console.error('[trashInvoiceDraft] failed:', err);
      throw new Error(trashRefusal(err));
    }
    setInvoices(prev => prev.filter(i => i.id !== d.copy.id));
    setDuplicated(null);
    navigate(`/invoices/${d.sourceId}`, { replace: true });
  };

  // Credit notes are written in the credit note editor (PRO-168)
  const openAvoir = () => navigate(`/invoices/${invoice.id}/credit-note`);


  // Once a credit note was issued on it, its lines stay as credited (PRO-168): corrections go through credit notes
  // Only a draft is edited (in the editor); an issued invoice is corrected with a credit note (DGI)
  const canEdit = writable && invoice.status === 'draft';
  // Header and footer bands of the organisation's template (PRO-167), in the new look
  const pageBand = paperBands(invoiceTemplate);



  const payable = isOverdue || invoice.status === 'pending';
  const paidHint = invoice.status === 'paid' ? 'Déjà réglée' : undefined;
  // The payment dialog's invoice, with what the withholdings need (from the lines)
  const dialogInvoice: PaymentDialogInvoice = {
    id: invoice.id,
    ref: invoiceRef(invoice),
    clientName: client.name,
    balance,
    due: invoice.due,
    withholding: invoiceWithholding(lines, { discountPct, taxRegime: orgSettings.taxRegime, scenario: clientWithholdingScenario }),
  };
  const overdueDays = isOverdue ? Math.max(1, daysOverdue(invoice.due)) : 0;

  return (
    <>
    <Page
      back={{ label: "Retour aux factures", onClick: () => navigate('/invoices') }}
      title={<span className="iv-title">Facture {invoice.status === 'draft' ? 'brouillon' : invoiceRef(invoice)}</span>}
      subtitle={(
        <span className="iv-sub">
          {/* Short, as on the board: « SONABEL · émise le 26/10 par Awa K. · échéance 25/11 ». The Responsable has its own card. */}
          <span>{client.name}</span>
          <span>{invoice.status === 'draft' ? 'pas encore émise' : <>émise le {dayMonth(invoice.issued)}{invoice.issuedByName && <> par {invoice.issuedByName}</>}</>}</span>
          <span>échéance {dayMonth(invoice.due)}</span>
        </span>
      )}
      documentTitle={`Facture ${invoiceRef(invoice)}`}
      actions={<>
        <IconBar
          label={`Actions pour ${invoiceRef(invoice)}`}
          trailing={canEdit ? <IconButton icon="edit" label="Modifier" onClick={() => navigate(`/invoices/${invoice.id}/edit`)} /> : undefined}
        >
          {writable && invoice.status !== 'draft' && (<>
            <IconButton icon="cash" label="Encaisser" onClick={() => pay.open(dialogInvoice)} disabled={!payable} hint={paidHint} />
            <IconButton
              icon="bell" label="Relancer" onClick={() => openSend('reminder')}
              disabled={!payable} hint={paidHint}
              badge={isOverdue ? { count: 1, label: `En retard de ${overdueDays}\u00a0j` } : undefined}
            />
          </>)}
          <IconButton icon="download" label="PDF" onClick={() => void handleDownloadPDF()} disabled={linesLoading} hint="Chargement…" />
          {credits && invoice.status !== 'draft' && (
            <IconButton icon="receipt-minus" label="Créer un avoir" onClick={openAvoir} disabled={creditable <= 0} hint="Rien à créditer" />
          )}
          {writable && (
            <IconButton icon="copy" label="Dupliquer" onClick={() => void handleDuplicate()} disabled={busyAction !== null || linesLoading} hint={busyAction === 'duplicate' ? 'Duplication…' : 'Chargement…'} />
          )}
        </IconBar>
        {writable && (payable || (invoice.status === 'draft' && canDelete(userRole))) && (
          <MoreMenu label="Autres actions" tip="Autres actions" className="ib-btn tone-neutral" items={[
            ...(payable ? [{ label: 'Envoyer la facture', icon: 'send', disabled: !paymentMethodsReady, run: () => openSend('send') }] : []),
            ...(invoice.status === 'draft' && canDelete(userRole) ? [{ label: 'Supprimer la facture', icon: 'trash', danger: true, disabled: busyAction !== null, run: () => void handleDelete() }] : []),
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
              actions={writable ? {
                onRemind: payable ? () => openSend('reminder') : undefined,
                onPay: payable ? () => pay.open(dialogInvoice) : undefined,
                onIssue: invoice.status === 'draft' ? requestIssue : undefined,
                issuing: busyAction === 'issue',
                issueDisabled: busyAction !== null || linesLoading || compliance.checking,
              } : undefined}
              paymentConfirm={pay.renderConfirm(invoice.id)}
              todoConfirm={reminded?.invoiceId === invoice.id ? (
                <ConfirmRow
                  key={reminded.key}
                  text={reminderConfirmText(client.name)}
                  sub={reminderConfirmSub(reminded.channel, invoiceRef(invoice))}
                  onExpire={() => setReminded(null)}
                />
              ) : duplicated?.copy.id === invoice.id ? (
                <ConfirmRow
                  key={duplicated.key}
                  {...duplicatedLine(duplicated.sourceRef)}
                  onUndo={() => undoDuplicate(duplicated)}
                  onExpire={() => setDuplicated(null)}
                />
              ) : issued?.invoiceId === invoice.id ? (
                <ConfirmRow key={issued.key} {...issuedLine(issued.number)} onExpire={() => setIssued(null)} />
              ) : undefined}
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
    {pay.dialog}
      {compliance.dialog}
      {stampAsk && (
        <IssueStampDialog kind="facture" stampPath={branding.stampPath} client={client.name} amount={`${fmt(total)} F CFA`} issuer={userLabel}
          onClose={() => setStampAsk(false)}
          onConfirm={stamped => { setStampAsk(false); void handleIssue(stamped); }} />
      )}
    </>
  );
}
