// A client's record beside the list (PRO-169): figures, Responsable, then one line per fact (identity, tax and
// social, contact, manager and bank: the record merged with the values read on its KYB pieces, src/lib/client-facts.ts),
// the state of the KYB pieces, documents of the Coffre, latest invoices and quotes, the ledger account, and the
// actions on it.

import { useEffect, useRef, useState } from 'react';
import KybPieces from '@/components/contacts/KybPieces';
import ClientIdentity, { type TakeFromPiece } from '@/components/contacts/ClientIdentity';
import ClientVaultSection, { type ClientVaultProps } from '@/components/contacts/ClientVaultSection';
import type { ClientDocumentsApi } from '@/lib/use-client-documents';
import { useApp } from '@/context/AppContext';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import StatusPill from '@/components/sales/StatusPill';
import { OwnerLine } from '@/components/owner/OwnerControls';
import { usePermissions } from '@/lib/use-permissions';
import { canEditClient } from '@/lib/permissions';
import { clientTypeDef, clientTypeOf } from '@/lib/client-type';
import { clientFacts, kybListedIds } from '@/lib/client-facts';
import { todayISO } from '@/lib/invoice-status';
import { invoiceRef } from '@/lib/invoice-number';
import { withIntent } from '@/lib/command-intent';
import { QUOTE_STATUS, invoiceRowStatus, type InvoiceRow } from '@/lib/sales-tables';
import type { ClientRow } from '@/lib/client-table';
import type { ClientRecord, Quote } from '@/lib/schemas';
import { clientInitials, fmt, fmtCompact, fmtDate } from '@/data';

const STATUS: Record<ClientRow['status'], string> = { active: 'Actif', lead: 'Prospect', inactive: 'Inactif' };

export default function ClientRecordPanel({ client, year, docs, kyb, vault, onEdit, onDelete, onClose, onTake }: {
  client: ClientRow | null;
  /** The KYB documents (PRO-176). */
  kyb?: ClientDocumentsApi;
  /** The client's documents of the Coffre (PRO-193); left out when the plan has no Coffre. */
  vault?: Omit<ClientVaultProps, 'writable'>;
  year: number;
  docs: { invoices: InvoiceRow[]; quotes: Quote[]; invoiceCount: number; quoteCount: number };
  onEdit: (code: string) => void;
  onDelete: (code: string) => void;
  onClose: () => void;
  /** « Reprendre » a value read on a KYB piece into the record (one field). */
  onTake?: (code: string, patch: Partial<ClientRecord>) => Promise<boolean>;
}) {
  const navigate = useNavigate();
  const { writable, deletable, postable } = usePermissions();
  const { orgSettings, userRole, userId } = useApp();
  const orgName = orgSettings.name;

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

  return (
    <aside className="cr-panel" aria-label={`Fiche de ${client.name}`}>
      <div className="cr-head">
        <div className={`cr-av ${client.av}`} aria-hidden="true">{clientInitials(client.name)}</div>
        <div className="cr-title">
          <h2 className="cr-name">{client.name}</h2>
          <div className="cr-sub">
            <span className="dt-tag" title={type.label}>{type.code}</span>
            <span>{type.label}</span>
            <StatusPill label={STATUS[client.status]} tone={client.status === 'active' ? 'paid' : client.status === 'lead' ? 'wait' : 'muted'} />
          </div>
        </div>
        <button type="button" className="icon-btn cr-close" onClick={onClose} aria-label="Fermer la fiche"><Icon name="x" size={16} ariaHidden /></button>
      </div>

      {(writable || deletable) && (
        <div className="cr-actions">
          {writable && (
            <button type="button" className="btn btn-primary cr-main" onClick={() => navigate('/invoices', withIntent({ command: 'new-invoice', client: client.code }))}>
              <Icon name="plus" size={15} ariaHidden /> Nouvelle facture
            </button>
          )}
          {editable && <button type="button" className="btn" onClick={() => onEdit(client.code)}><Icon name="edit" size={15} ariaHidden /> Modifier</button>}
          {deletable && <MoreMenu label={`Autres actions pour ${client.name}`} onDelete={() => onDelete(client.code)} />}
        </div>
      )}

      <dl className="cr-figures">
        <div><dt>Facturé {year}</dt><dd>{fmtCompact(client.invoicedYear)} <small>F CFA</small></dd></div>
        <div><dt>Payé</dt><dd>{fmtCompact(client.paid)} <small>F CFA</small></dd></div>
        <div><dt>Solde dû</dt><dd className={client.late ? 'dt-late' : undefined}>{fmtCompact(client.balance)} <small>F CFA</small></dd></div>
      </dl>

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
    </aside>
  );
}

/** « ⋯ » next to the record's buttons: rarely used, risky actions. */
function MoreMenu({ label, onDelete }: { label: string; onDelete: () => void }) {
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
      <button ref={btnRef} type="button" className="btn cr-more" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen(o => !o)}>
        <Icon name="dots" size={16} ariaHidden />
      </button>
      {open && (
        <div className="dt-menu" role="menu" aria-label={label}>
          <button type="button" role="menuitem" className="dt-mi danger" onClick={() => { setOpen(false); onDelete(); }}>
            <Icon name="trash" size={15} ariaHidden /> Supprimer le client
          </button>
        </div>
      )}
    </div>
  );
}

