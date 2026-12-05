// Comptabilité › Coffre (PRO-193): the organisation's documents in one place. Files dropped here are read
// automatically (Workers AI, worker/documents.ts), then linked to the record they clearly belong to; a value read
// with a low confidence is flagged « à vérifier » and corrected with a click. Clients' KYB files show read-only.
// Members only get their own documents and those of their records (RLS), so they have no team switch.
// ?client=CODE (« Ouvrir dans le Coffre » of a client record) shows only that client's documents.

import { useCallback, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Page from '@/components/Page';
import Icon from '@/components/Icon';
import ConfirmModal from '@/components/ConfirmModal';
import DataTable, { SummaryStrip, type Column, type StatusFilter } from '@/components/DataTable';
import StatusPill from '@/components/sales/StatusPill';
import VaultDrop from '@/components/vault/VaultDrop';
import VaultDrawer from '@/components/vault/VaultDrawer';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { useDocuments } from '@/lib/use-documents';
import { invoiceRef } from '@/lib/invoice-number';
import { fmt, fmtDate } from '@/data';
import {
  DOC_KIND_LABEL, clientVaultDocuments, docLinks, fieldState, fieldsToCheck, isUnlinked, linkLabel, readStateLabel, readStateTone,
  type DocKind, type LinkLabelContext, type VaultDocument,
} from '@/lib/vault';

const KIND_ICON: Record<DocKind, string> = {
  recu: 'receipt', facture_fournisseur: 'file-invoice', releve: 'report-money',
  contrat: 'file-text', attestation: 'shield-check', autre: 'paperclip',
};

const FILTERS: StatusFilter<VaultDocument>[] = [
  { key: 'recu', label: 'Reçus', match: d => d.kind === 'recu' },
  { key: 'facture_fournisseur', label: 'Factures fournisseur', match: d => d.kind === 'facture_fournisseur' },
  { key: 'releve', label: 'Relevés', match: d => d.kind === 'releve' },
  { key: 'contrat', label: 'Contrats', match: d => d.kind === 'contrat' },
  { key: 'attestation', label: 'Attestations', match: d => d.kind === 'attestation' },
  { key: 'autre', label: 'Autres', match: d => d.kind === 'autre' },
  { key: 'unlinked', label: 'Non rattachés', match: d => d.source === 'vault' && isUnlinked(d) },
];

const SEARCH = {
  placeholder: 'Rechercher un document, un fournisseur, un numéro…',
  text: (d: VaultDocument) => [d.title, d.fileName, d.supplierName, d.supplierIfu, d.docNumber, DOC_KIND_LABEL[d.kind]].filter(Boolean).join(' '),
};

export default function VaultPage() {
  const api = useDocuments();
  const { writable, deletable } = usePermissions();
  const { userRole, userId, clients, clientsMap, invoices, quotes } = useApp();
  const [params, setParams] = useSearchParams();
  const clientFilter = params.get('client');
  const rows = useMemo(() => (clientFilter
    ? clientVaultDocuments(
      api.docs, clientFilter,
      invoices.filter(i => i.client === clientFilter).map(i => i.id),
      quotes.filter(q => q.client === clientFilter).map(q => q.id),
    )
    : api.docs), [api.docs, clientFilter, invoices, quotes]);
  const clearClient = () => setParams(p => { p.delete('client'); return p; }, { replace: true });
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<VaultDocument | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const open = openId ? api.docs.find(d => d.id === openId) ?? null : null;
  const close = useCallback(() => setOpenId(null), []);

  const labels: LinkLabelContext = useMemo(() => ({
    clients: clientsMap,
    invoices: invoices.map(i => ({ id: i.id, number: i.number })),
    supplierBills: api.supplierBills.map(b => ({ id: b.id, piece: b.piece, supplier: b.supplier })),
  }), [clientsMap, invoices, api.supplierBills]);

  const pickClients = useMemo(() => [...clients].sort((a, b) => a.name.localeCompare(b.name, 'fr')).map(c => ({ code: c.code, name: c.name })), [clients]);
  const pickInvoices = useMemo(() => invoices
    .filter(i => i.status !== 'draft')
    .map(i => ({ id: i.id, ref: invoiceRef(i), clientName: clientsMap[i.client]?.name ?? i.client })), [invoices, clientsMap]);

  // Members only see their own documents (the database filters them): no « Mes documents » switch
  const mine = useMemo(() => (userRole === 'member' ? undefined : {
    label: 'Mes documents', allLabel: 'Toute l’équipe', isMine: (d: VaultDocument) => !!d.uploadedBy && d.uploadedBy === userId,
  }), [userRole, userId]);

  const columns: Column<VaultDocument>[] = useMemo(() => [
    {
      key: 'icon', header: <span className="sr-only">Type de fichier</span>, width: '36px',
      cell: d => (
        <span className={`vault-ico${d.source === 'kyb' ? ' kyb' : ''}`}>
          <Icon name={d.source === 'kyb' ? 'folder' : KIND_ICON[d.kind]} size={15} ariaHidden />
        </span>
      ),
    },
    {
      key: 'doc', header: 'Document',
      cell: d => (
        <div className="vault-doc-cell">
          <span className="vault-doc-title">{d.title || d.fileName}</span>
          <span className="dt-muted vault-doc-sub">{d.supplierName ?? d.fileName}</span>
        </div>
      ),
    },
    { key: 'kind', header: 'Type', cell: d => (d.source === 'kyb' ? 'Dossier KYB' : DOC_KIND_LABEL[d.kind]) },
    { key: 'date', header: 'Date', cell: d => (d.docDate ? fmtDate(d.docDate) : <span className="dt-muted">—</span>) },
    {
      key: 'amount', header: 'Montant (TTC)', align: 'right',
      cell: d => {
        if (d.amountTtc === undefined) return <span className="dt-muted">—</span>;
        const st = fieldState(d, 'amount_ttc');
        return (
          <span className={`vault-amount${st === 'ocr-check' ? ' check' : ''}`}>
            {(st === 'ocr' || st === 'ocr-check') && <Icon name="sparkles" size={12} className="ai-mark" ariaHidden />}
            {fmt(d.amountTtc)} F
          </span>
        );
      },
    },
    {
      key: 'links', header: 'Rattaché à',
      cell: d => {
        const links = docLinks(d);
        if (!links.length) return <span className="vault-unlinked">Non rattaché</span>;
        return <span className="vault-links-cell">{links.map(l => linkLabel(l.key, l.id, labels)).join(', ')}</span>;
      },
    },
    { key: 'read', header: 'Lecture', cell: d => <StatusPill label={readStateLabel(d)} tone={readStateTone(d)} /> },
    {
      key: 'by', header: 'Ajouté par',
      cell: d => (
        <div className="vault-doc-cell">
          <span>{d.uploadedByName ?? '—'}</span>
          {d.uploadedAt && <span className="dt-muted vault-doc-sub">{fmtDate(d.uploadedAt.slice(0, 10))}</span>}
        </div>
      ),
    },
  ], [labels]);

  const figures = useMemo(() => {
    const vault = rows.filter(d => d.source === 'vault');
    return {
      total: rows.length,
      toCheck: vault.filter(d => d.readStatus === 'to_check' && fieldsToCheck(d).length > 0).length,
      unlinked: vault.filter(isUnlinked).length,
    };
  }, [rows]);

  return (
    <Page
      section={{ icon: 'notebook', label: 'Comptabilité' }}
      title="Coffre"
      subtitle="Les documents de l’entreprise, au même endroit"
      status={api.loading ? 'loading' : api.failed ? 'error' : 'ready'}
      skeleton={{ variant: 'table-only', rows: 8 }}
      errorMessage="Les documents n’ont pas pu être chargés."
      onRetry={api.reload}
      mainStyle={{ position: 'relative' }}
      actions={writable && (
        <button type="button" className="btn btn-primary" onClick={() => fileInput.current?.click()}>
          <Icon name="upload" size={15} ariaHidden />Importer des documents
        </button>
      )}
    >
      {writable && <VaultDrop onFiles={files => {
        // Filtered on a client: link the file to that client (as from the client record), so it shows in the list.
        void api.uploadMany(files, clientFilter ? { link: { key: 'clientCode', id: clientFilter } } : undefined);
      }} queued={api.queued} inputRef={fileInput} />}

      <SummaryStrip items={[
        { label: 'Documents', value: figures.total },
        { label: 'À vérifier', value: figures.toCheck, note: figures.toCheck ? 'valeurs peu lisibles' : 'aucun', tone: figures.toCheck ? 'late' : 'good' },
        { label: 'Non rattachés', value: figures.unlinked, note: figures.unlinked ? 'à rattacher' : 'aucun', tone: figures.unlinked ? 'late' : 'good' },
      ]} />

      {clientFilter && (
        <div className="vault-client-filter" role="status">
          <Icon name="user" size={14} ariaHidden />
          <span>Documents de <b>{clientsMap[clientFilter]?.name ?? clientFilter}</b></span>
          <button type="button" className="btn btn-sm" onClick={clearClient}>
            <Icon name="x" size={13} ariaHidden />Voir tous les documents
          </button>
        </div>
      )}

      <DataTable
        caption="Coffre"
        rows={rows}
        rowKey={d => d.id}
        rowLabel={d => d.title || d.fileName}
        noun={{ one: 'document', many: 'documents' }}
        allLabel="Tous"
        columns={columns}
        filters={FILTERS}
        search={SEARCH}
        mine={mine}
        onRowClick={d => setOpenId(d.id)}
        emptyMessage={writable ? 'Aucun document : déposez vos premiers reçus et factures ci-dessus.' : 'Aucun document.'}
      />

      {open && (
        <VaultDrawer
          key={open.id}
          doc={open}
          api={api}
          writable={writable}
          deletable={deletable}
          labels={labels}
          clients={pickClients}
          invoices={pickInvoices}
          onDelete={() => setConfirmDelete(open)}
          onClose={close}
        />
      )}

      {confirmDelete && (
        <ConfirmModal
          title="Supprimer ce document ?"
          body={`« ${confirmDelete.title || confirmDelete.fileName} » et son fichier seront supprimés du Coffre. Cette action est définitive.`}
          onConfirm={async () => {
            const doc = confirmDelete;
            setConfirmDelete(null);
            if (await api.remove(doc)) setOpenId(null);
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </Page>
  );
}
