// A client's record beside the list (PRO-169): its actions as icon buttons on the name line (lot 2: Nouvelle
// facture, Encaisser, Relancer, then « ⋯ » with Modifier and Supprimer), the « Paiements · 6 derniers mois » block (ClientPayments), Responsable,
// then one line per fact (identity, tax and social, contact, manager and bank: the record merged with the values read
// on its KYB pieces, src/lib/client-facts.ts), the state of the KYB pieces, documents of the Coffre, latest invoices
// and quotes, and the ledger account.
// « Encaisser » and « Relancer » run the shared flows over the page (payment dialog, send dialog); their green
// confirmation line, with « Annuler » for a payment, shows at the top of the Paiements block.

import { useEffect, useMemo, useRef, useState } from 'react';
import KybPieces from '@/components/contacts/KybPieces';
import ClientIdentity, { type TakeFromPiece } from '@/components/contacts/ClientIdentity';
import ClientVaultSection, { type ClientVaultProps } from '@/components/contacts/ClientVaultSection';
import type { ClientDocumentsApi } from '@/lib/use-client-documents';
import { useApp } from '@/context/AppContext';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import IconBar, { IconButton } from '@/components/IconBar';
import StatusPill from '@/components/sales/StatusPill';
import ClientPayments from '@/components/contacts/ClientPayments';
import { clientPayments } from '@/lib/client-payments';
import { termDays } from '@/lib/invoice-detail';
import { paymentDialogInvoice, paymentOutcomeSub } from '@/lib/payment-flow';
import { usePaymentFlow } from '@/lib/use-payment-flow';
import { useReminderFlow } from '@/lib/use-reminder-flow';
import { useCreditNotes } from '@/lib/use-credit-notes';
import { OwnerLine } from '@/components/owner/OwnerControls';
import { usePermissions } from '@/lib/use-permissions';
import { canEditClient } from '@/lib/permissions';
import { clientTypeDef, clientTypeOf } from '@/lib/client-type';
import { clientFacts, kybListedIds } from '@/lib/client-facts';
import { todayISO } from '@/lib/invoice-status';
import { invoiceRef } from '@/lib/invoice-number';
import { withIntent } from '@/lib/command-intent';
import { QUOTE_STATUS, invoiceRowStatus, invoiceRows, type InvoiceRow } from '@/lib/sales-tables';
import type { ClientRow } from '@/lib/client-table';
import type { ClientRecord, Quote } from '@/lib/schemas';
import { clientInitials, fmt, fmtDate } from '@/data';

const STATUS: Record<ClientRow['status'], string> = { active: 'Actif', lead: 'Prospect', inactive: 'Inactif' };

export default function ClientRecordPanel({ client, docs, kyb, vault, onEdit, onDelete, onClose, onTake }: {
  client: ClientRow | null;
  /** The KYB documents (PRO-176). */
  kyb?: ClientDocumentsApi;
  /** The client's documents of the Coffre (PRO-193); left out when the plan has no Coffre. */
  vault?: Omit<ClientVaultProps, 'writable'>;
  /** No longer shown (« Reçu » is the current calendar year); kept for the caller. */
  year?: number;
  docs: { invoices: InvoiceRow[]; quotes: Quote[]; invoiceCount: number; quoteCount: number };
  onEdit: (code: string) => void;
  onDelete: (code: string) => void;
  onClose: () => void;
  /** « Reprendre » a value read on a KYB piece into the record (one field). */
  onTake?: (code: string, patch: Partial<ClientRecord>) => Promise<boolean>;
}) {
  const navigate = useNavigate();
  const { writable, deletable, postable } = usePermissions();
  const { orgSettings, userRole, userId, invoices, payments } = useApp();
  const orgName = orgSettings.name;
  const creditNotes = useCreditNotes();
  // Short line for the narrow panel; no « rejoint Réglé »: nothing moves here
  const pay = usePaymentFlow({ style: 'short', sub: c => paymentOutcomeSub(c, true) });
  const remind = useReminderFlow();
  const code = client?.code;

  // This client's invoices with their balances (credit notes included), as the list counts them
  const rows = useMemo(
    () => (code ? invoiceRows(invoices.filter(i => i.client === code), payments, creditNotes) : []),
    [code, invoices, payments, creditNotes],
  );
  const terms = termDays(orgSettings.paymentTerms);
  const paymentsData = useMemo(
    () => (client ? clientPayments(rows, payments, client, terms) : null),
    [client, rows, payments, terms],
  );
  const byDue = (a: InvoiceRow, b: InvoiceRow) => a.due.localeCompare(b.due);
  const open = rows.filter(r => (r.status === 'pending' || r.status === 'overdue') && r.balance > 0).sort(byDue);
  const late = open.filter(r => r.status === 'overdue');

  // A confirmation line belongs to the client it was taken on: switching client closes them
  const flows = useRef({ pay, remind });
  useEffect(() => { flows.current = { pay, remind }; });
  useEffect(() => {
    const f = flows;
    return () => {
      for (const c of f.current.pay.confirmations) f.current.pay.dismiss(c.invoiceId);
      for (const c of f.current.remind.confirmations) f.current.remind.dismiss(c.invoiceId);
    };
  }, [code]);

  if (!client) {
    return (
      <aside className="cr-panel cr-empty" aria-label="Fiche client">
        <Icon name="user" size={22} ariaHidden />
        <p>Sélectionnez un client pour voir sa fiche.</p>
      </aside>
    );
  }

  const type = clientTypeDef(clientTypeOf(client));
  const kybDocs = kyb ? kyb.docs.filter(d => d.clientCode === client.code) : [];
  const facts = clientFacts(client, type.code, kybDocs, todayISO(), kyb?.readingLive);
  // The KYB files « Pièces KYB » lists (those the client's type asks for): the others stay under « Documents »
  const kybListed = kyb ? kybListedIds(facts, kyb.loading) : undefined;
  // « Modifier », « Reprendre » and « Garder la fiche »: only who may edit this client (a member, their own clients)
  const editable = canEditClient(userRole, userId, client.ownerId);
  const take: TakeFromPiece | undefined = onTake && (patch => onTake(client.code, patch));
  // Modifier and Supprimer sit in « ⋯ », so the icon bar fits on the name line
  const recordActions = (editable || deletable) && (
    <MoreMenu
      label={`Autres actions pour ${client.name}`}
      onEdit={editable ? () => onEdit(client.code) : undefined}
      onDelete={deletable ? () => onDelete(client.code) : undefined}
    />
  );
  // The lines of the actions just taken on this client's invoices, newest first
  const ids = new Set(rows.map(r => r.id));
  const confirmations = [
    ...pay.confirmations.filter(c => ids.has(c.invoiceId)).map(c => pay.renderConfirm(c.invoiceId)),
    ...remind.confirmations.filter(c => ids.has(c.invoiceId)).map(c => remind.renderConfirm(c.invoiceId)),
  ];

  return (
    <aside className="cr-panel" aria-label={`Fiche de ${client.name}`}>
      <div className="cr-head cp-head">
        <div className="cr-av" aria-hidden="true">{clientInitials(client.name)}</div>
        <div className="cr-title">
          <h2 className="cr-name" title={client.name}>{client.name}</h2>
          <div className="cr-sub" title={`${type.label} · ${STATUS[client.status]}`}>
            <span>{type.code}</span>
            <span aria-hidden="true">·</span>
            <span className={`cp-status ${client.status}`}>{STATUS[client.status]}</span>
          </div>
        </div>
        {(writable || editable || deletable) && (
          <IconBar
            label={`Actions pour ${client.name}`}
            // Modifier after a separator, when there is something before it
            trailing={writable && recordActions}
          >
            {writable && <>
              <IconButton icon="file-plus" label="Nouvelle facture" onClick={() => navigate('/invoices', withIntent({ command: 'new-invoice', client: client.code }))} />
              <IconButton
                icon="cash" label="Enregistrer un encaissement" disabled={open.length === 0} hint="Aucune facture à encaisser"
                onClick={() => {
                  const list = open.map(r => paymentDialogInvoice(r, { payments, clientName: client.name, creditNotes }));
                  if (list.length === 1) pay.open(list[0]); else pay.openPicker(list);
                }}
              />
              <IconButton
                icon="bell" label="Relancer" disabled={late.length === 0 || remind.preparing !== null}
                hint={late.length === 0 ? 'Aucune facture en retard' : 'Relance en préparation…'}
                badge={{ count: late.length, label: late.length > 1 ? `${late.length} factures en retard` : '1 facture en retard' }}
                // The oldest late invoice first: the next click reminds the next one once it is paid
                onClick={() => remind.open(late[0].id)}
              />
            </>}
            {!writable && recordActions}
          </IconBar>
        )}
        <button type="button" className="icon-btn cr-close" onClick={onClose} aria-label="Fermer la fiche"><Icon name="x" size={16} ariaHidden /></button>
      </div>

      {paymentsData && (
        <ClientPayments
          data={paymentsData}
          confirmations={confirmations.length > 0 ? confirmations : undefined}
        />
      )}

      <section className="cr-section">
        <OwnerLine table="clients" id={client.code} ownerId={client.ownerId} ownerName={client.ownerName} />
      </section>

      <ClientIdentity facts={facts} api={kyb} writable={editable} onTake={take} />

      {kyb && (
        <KybPieces
          client={client}
          type={type.code}
          docs={kybDocs}
          api={kyb}
          can={{ write: writable, check: postable, remove: deletable }}
          orgName={orgName}
          coffreUrl={vault?.coffreUrl}
        />
      )}

      {vault && <ClientVaultSection client={client} writable={writable} kybListed={kybListed} {...vault} />}

      <section className="cr-section">
        <h3>Factures <span className="cr-count">{docs.invoiceCount}</span></h3>
        {docs.invoices.length === 0 ? <p className="dt-muted">Aucune facture.</p> : (
          <ul className="cr-docs">
            {docs.invoices.map(i => (
              <li key={i.id}>
                <button type="button" className="dt-linkcell" onClick={() => navigate(`/invoices/${i.id}`)}>{i.status === 'draft' ? 'Brouillon' : invoiceRef(i)}</button>
                <span className="cr-doc-date">{fmtDate(i.issued)}</span>
                <span className="cr-doc-amt">{fmt(i.amount)}</span>
                <StatusPill {...invoiceRowStatus(i)} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="cr-section">
        <h3>Devis <span className="cr-count">{docs.quoteCount}</span></h3>
        {docs.quotes.length === 0 ? <p className="dt-muted">Aucun devis.</p> : (
          <ul className="cr-docs">
            {docs.quotes.map(q => (
              <li key={q.id}>
                <button type="button" className="dt-linkcell" onClick={() => navigate(`/quotes/${q.id}`)}>{q.id}</button>
                <span className="cr-doc-date">{fmtDate(q.issued)}</span>
                <span className="cr-doc-amt">{fmt(q.amount)}</span>
                <StatusPill {...QUOTE_STATUS[q.status]} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {postable && (
        <section className="cr-section">
          <h3>Comptabilité</h3>
          <dl>
            <div className="cr-row"><dt>Compte</dt><dd>411 Clients · réf. {client.code}</dd></div>
          </dl>
        </section>
      )}
      {pay.dialog}
      {remind.dialog}
    </aside>
  );
}

/** « ⋯ » next to the record's buttons: rarely used, risky actions. */
function MoreMenu({ label, onEdit, onDelete }: { label: string; onEdit?: () => void; onDelete?: () => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: Event) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus(); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('focusin', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('focusin', away); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div className="dt-menu-root" ref={rootRef}>
      <button ref={btnRef} type="button" className="ib-btn" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen(o => !o)}>
        <Icon name="dots" size={15} ariaHidden />
      </button>
      {open && (
        <div className="dt-menu" role="menu" aria-label={label}>
          {onEdit && (
            <button type="button" role="menuitem" className="dt-mi" onClick={() => { setOpen(false); onEdit(); }}>
              <Icon name="edit" size={15} ariaHidden /> Modifier le client
            </button>
          )}
          {onDelete && (
            <button type="button" role="menuitem" className="dt-mi danger" onClick={() => { setOpen(false); onDelete(); }}>
              <Icon name="trash" size={15} ariaHidden /> Supprimer le client
            </button>
          )}
        </div>
      )}
    </div>
  );
}

