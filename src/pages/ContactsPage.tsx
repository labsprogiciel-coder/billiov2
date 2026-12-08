import { invoiceRef } from '@/lib/invoice-number';
import { useState, useMemo, useEffect, useRef } from 'react';
import { usePermissions } from '@/lib/use-permissions';
import { useSearchParams } from 'react-router-dom';
import Icon from '@/components/Icon';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { useApp } from '@/context/AppContext';
import FiscalDivisionSelect from '@/components/FiscalDivisionSelect';
import { createClient, updateClient, removeClient } from '@/lib/api/clients';
import { getFiscalIdLabel, OHADA_COUNTRY_NAMES } from '@/lib/ohada';
import { clientTypeOf } from '@/lib/client-type';
import type { ClientStatus, ClientRecord, NewClientForm } from '@/lib/schemas';
import Page from '@/components/Page';
import { useCommandIntent } from '@/lib/command-intent';
import ClientList from '@/components/contacts/ClientList';
import ClientRecordPanel from '@/components/contacts/ClientRecordPanel';
import ClientEditDialog, { ClientTypeSelect } from '@/components/contacts/ClientEditDialog';
import { useCreditNotes } from '@/lib/use-credit-notes';
import { useClientDocuments } from '@/lib/use-client-documents';
import { kybItems, kybSummary } from '@/lib/kyb';
import { todayISO } from '@/lib/invoice-status';
import { invoiceRows } from '@/lib/sales-tables';
import { clientDocuments, clientRows } from '@/lib/client-table';
import { useDocuments } from '@/lib/use-documents';
import { useModules } from '@/lib/use-modules';
import { clientVaultDocuments } from '@/lib/vault';
import { ROUTE_FEATURE } from '@/lib/nav';
import { clientDocumentCount, clientForm, clientPatch, ifuHint, previousValues } from '@/lib/client-edit';
import { plural, quoted, useRecordLines, type RecordLine } from '@/lib/record-lines';
import { useDeferred } from '@/lib/use-deferred';
import { csvBlob } from '@/lib/csv';
import { downloadBlob } from '@/lib/download';
import { clientsCsvHeader, clientsCsvRows } from '@/lib/client-list';

const EMPTY_FORM: NewClientForm = { name: '', contact: '', email: '', phone: '', city: '', country: 'Burkina Faso', status: 'active', ifu: '', rccm: '', taxRegime: '', fiscalDivision: '', clientType: 'PM' };
/** « Paie en » of the list, its hover card and the record: the invoices settled in the last 12 months (ClientPayments board). */
const DELAY_MONTHS = 12;

// ─── Main page ────────────────────────────────────────────────────────────────

export default function ContactsPage() {
  const { writable, postable } = usePermissions();
  const [searchParams] = useSearchParams();
  // Clients data
  const { clients, setClients, invoices, quotes, payments, orgId, showToast, loading: clientsLoading, hasFeature } = useApp();
  const { accounting: accountingOn } = useModules();
  // ?client=CODE opens that client's record and its form (link from the invoice compliance warning)
  const [linkedClient] = useState(() => searchParams.get('client'));
  const [clientPanel, setClientPanel] = useState<null | { kind: 'new' }>(null);
  const [form, setForm] = useState<NewClientForm>(EMPTY_FORM);
  // From the command box (PRO-162): a new client, or one found by the search
  useCommandIntent(intent => {
    if (intent.command === 'open-client') {
      // ERP look: the record opens beside the list (PRO-169)
      setSelectedCode(intent.client);
      return;
    }
    if (intent.command !== 'new-client' || !writable) return false;
    setClientPanel({ kind: 'new' });
  }, !clientsLoading);
  // ERP look (PRO-169): the client whose record shows beside the list
  const [selectedCode, setSelectedCode] = useState<string | null>(() => linkedClient);
  // « Modifier le client »: the client whose form is open in its dialog
  const [editing, setEditing] = useState<string | null>(null);
  // The green « Annuler » lines of the record (src/lib/record-lines.ts): no toast but for errors
  const recordLines = useRecordLines();
  // « Supprimer le client »: gone from the list at once, deleted once its line has run out
  const deletes = useDeferred<ClientRecord>(cl => { void deleteForGood(cl); });

  // ── useMemo calls must be unconditional (before any early return) ─────────

  // ERP look: each client's figures from the invoices' real balances
  const creditNotes = useCreditNotes();
  const year = new Date().getFullYear();
  const invRows = useMemo(() => invoiceRows(invoices, payments, creditNotes), [invoices, payments, creditNotes]);
  const deleting = useMemo(() => new Set(deletes.pending.map(d => d.key)), [deletes.pending]);
  const cRows = useMemo(
    () => clientRows(clients.filter(c => !deleting.has(c.code)), invRows, year, payments, todayISO(), DELAY_MONTHS),
    [clients, deleting, invRows, year, payments],
  );
  const selectedRow = cRows.find(c => c.code === selectedCode) ?? null;
  // KYB documents (PRO-176): every client's status for the list, details for the record
  const kyb = useClientDocuments();
  const kybByClient = useMemo(() => {
    const today = todayISO();
    return new Map(clients.map(c => [c.code, kybSummary(kybItems(clientTypeOf(c), kyb.docs.filter(d => d.clientCode === c.code), today))]));
  }, [clients, kyb.docs]);
  const selectedDocs = useMemo(() => clientDocuments(selectedCode ?? '', invRows, quotes), [selectedCode, invRows, quotes]);
  // The Coffre's documents (PRO-193), once for the page; the KYB files are those loaded above
  const coffreOn = hasFeature(ROUTE_FEATURE['/accounting/coffre']);
  const vaultApi = useDocuments({ kyb: kyb.docs, supplierBills: false, enabled: coffreOn });
  const selectedVaultDocs = useMemo(() => {
    if (!coffreOn || !selectedCode) return null;
    const invs = invoices.filter(i => i.client === selectedCode);
    return {
      docs: clientVaultDocuments(vaultApi.docs, selectedCode, invs.map(i => i.id), quotes.filter(q => q.client === selectedCode).map(q => q.id)),
      refs: new Map(invs.map(i => [i.id, invoiceRef(i)])),
    };
  }, [coffreOn, selectedCode, invoices, quotes, vaultApi.docs]);
  const selectedVault = selectedVaultDocs && selectedCode ? {
    docs: selectedVaultDocs.docs,
    api: vaultApi,
    invoiceRef: (id: string) => selectedVaultDocs.refs.get(id) ?? id,
    // The Coffre is an accounting page: admins and accountants, with the accounting module on
    coffreUrl: postable && accountingOn ? `/accounting/coffre?client=${encodeURIComponent(selectedCode)}` : undefined,
  } : undefined;

  const loading = clientsLoading;
  // Opens the linked client's form once it is loaded (writers only)
  const linkedEditOpened = useRef(false);
  useEffect(() => {
    if (!linkedClient || linkedEditOpened.current || !writable) return;
    if (!clients.some(c => c.code === linkedClient)) return;
    linkedEditOpened.current = true;
    setEditing(linkedClient);
  }, [linkedClient, clients, writable]);

  // Invoices, quotes and payments reference clients by code; deleting a client
  // that has any would leave those documents without a client.
  const documentCount = (code: string) => clientDocumentCount(code, { invoices, quotes, payments });

  /** « Annuler »: the record's values as they were (an error is shown in the line). */
  async function restoreClient(code: string, before: Partial<ClientRecord>) {
    try {
      await updateClient(orgId, code, before);
    } catch (err) {
      console.error('[updateClient]', err);
      throw new Error('la fiche n’a pas pu être remise comme avant.');
    }
    setClients(prev => prev.map(c => c.code === code ? { ...c, ...before } : c));
  }

  /** The edit dialog's « Enregistrer »: saved, then a green line at the top of the record. */
  async function saveEdit(cl: ClientRecord, form: NewClientForm): Promise<boolean> {
    const patch = clientPatch(form);
    const before = previousValues(cl, patch);
    setClients(prev => prev.map(c => c.code === cl.code ? { ...c, ...patch } : c));
    try {
      await updateClient(orgId, cl.code, patch);
    } catch (err) {
      setClients(prev => prev.map(c => c.code === cl.code ? { ...c, ...before } : c));
      showToast('Erreur lors de la mise à jour. Veuillez réessayer.', true);
      console.error('[updateClient]', err);
      return false;
    }
    setSelectedCode(cl.code);
    recordLines.push({
      clientCode: cl.code, where: 'record', text: `${quoted(patch.name ?? cl.name)} mis à jour`, sub: 'Fiche client',
      onUndo: () => restoreClient(cl.code, before),
    });
    return true;
  }
  // « Reprendre » on the record: one field from a value read on a KYB piece, saved first (not optimistic); its line
  // shows on the fact line it changed
  async function takeFromPiece(code: string, patch: Partial<ClientRecord>, where = 'record'): Promise<boolean> {
    const cl = clients.find(c => c.code === code);
    const before = cl ? previousValues(cl, patch) : null;
    try {
      await updateClient(orgId, code, patch);
      setClients(prev => prev.map(c => c.code === code ? { ...c, ...patch } : c));
    } catch (err) {
      console.error('[updateClient]', err);
      showToast('La fiche n’a pas pu être mise à jour. Veuillez réessayer.', true);
      return false;
    }
    recordLines.push({
      clientCode: code, where, text: 'Fiche mise à jour', sub: 'valeur reprise de la pièce',
      onUndo: before ? () => restoreClient(code, before) : undefined,
    });
    return true;
  }

  /** « Supprimer le client »: at once, with 8 s to take it back; a client with documents passes to Inactif instead. */
  function deleteOrArchive(cl: ClientRecord | undefined) {
    if (!cl) return;
    const n = documentCount(cl.code);
    if (n > 0) { void archiveClient(cl, n); return; }
    deletes.start(cl.code, cl);
  }

  async function archiveClient(cl: ClientRecord, documents: number) {
    const before = cl.status;
    try {
      await updateClient(orgId, cl.code, { status: 'inactive' });
    } catch (err) {
      console.error('[archiveClient]', err);
      showToast('Erreur lors de la mise à jour. Veuillez réessayer.', true);
      return;
    }
    setClients(prev => prev.map(c => c.code === cl.code ? { ...c, status: 'inactive' } : c));
    recordLines.push({
      clientCode: cl.code, where: 'record', text: `${quoted(cl.name)} passé en Inactif`,
      sub: `${plural(documents, 'document')} : historique gardé`,
      onUndo: () => restoreClient(cl.code, { status: before }),
    });
  }

  async function deleteForGood(cl: ClientRecord) {
    try {
      await removeClient(orgId, cl.code);
      setClients(prev => prev.filter(c => c.code !== cl.code));
    } catch (err) {
      showToast('Erreur lors de la suppression. Veuillez réessayer.', true);
      console.error('[removeClient]', err);
    }
  }

  if (loading) return <PageSkeleton title="Contacts" subtitle="Vos clients" variant="accounting" rows={6} />;

  function closeClientPanel() { setClientPanel(null); }
  // « Exporter »: the client list with its figures, as a CSV for Excel
  function exportClients() {
    if (cRows.length === 0) { showToast('Aucun client à exporter.', true); return; }
    downloadBlob(csvBlob(clientsCsvHeader(year), clientsCsvRows(cRows)), `clients-${todayISO()}.csv`);
  }
  const editClient = editing ? clients.find(c => c.code === editing) ?? null : null;
  const lines: RecordLine[] = [
    ...recordLines.lines,
    ...deletes.pending.map(d => ({
      id: `deleted:${d.key}:${d.n}`, clientCode: d.key, where: 'deleted', text: `${quoted(d.item.name)} supprimé`,
      countdown: deletes.countdownOf(d), onExpire: () => {}, onUndo: () => deletes.cancel(d),
    })),
    ...(kyb.lines ?? []),
  ];
  async function handleAddClient(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return;
    if (!orgId) { showToast('Impossible de sauvegarder : organisation introuvable.', true); return; }
    const avs = ['av-a','av-b','av-c','av-d','av-e','av-f','av-g','av-h'];
    const payload = { av: avs[clients.length % avs.length], name: form.name, contact: form.contact || '—', email: form.email || '—', phone: form.phone || '—', city: form.city || '—', country: form.country || 'Burkina Faso', ifu: form.ifu, rccm: form.rccm, taxRegime: form.taxRegime, fiscalDivision: form.fiscalDivision, clientType: form.clientType, status: form.status };
    try {
      // The code comes from the server sequence, so the client is added once it exists
      const created = await createClient(orgId, payload);
      setClients(prev => prev.some(c => c.code === created.code) ? prev : [created, ...prev]);
      setForm(EMPTY_FORM);
      closeClientPanel();
      showToast(`${quoted(created.name)} ajouté`);
    } catch (err) {
      showToast('Erreur lors de l’enregistrement du client. Veuillez réessayer.', true);
      console.error('[createClient]', err);
    }
  }

  return (
    <>
      <Page
        title="Contacts"
        subtitle="Vos clients"
        actions={<>
          <button className="btn" onClick={exportClients}><Icon name="download" size={15} />Exporter</button>
          {writable && <button className="btn btn-primary" onClick={() => setClientPanel({ kind: 'new' })}><Icon name="user-plus" size={15} />Nouveau client</button>}
        </>}
        mainStyle={{ position: 'relative' }}
      >
          {/* ── Contextual KPI strip ──────────────────────────────────────── */}

          {/* ── Clients tab, ERP look (PRO-169): list with the record beside it ── */}
              <div className="cr-split">
                <ClientList rows={cRows} invoices={invRows} year={year} selected={selectedCode} onSelect={setSelectedCode} kyb={kybByClient} />
                <ClientRecordPanel
                  client={selectedRow}
                  year={year}
                  docs={selectedDocs}
                  kyb={kyb}
                  vault={selectedVault}
                  onClose={() => setSelectedCode(null)}
                  onTake={takeFromPiece}
                  onEdit={setEditing}
                  onDelete={code => deleteOrArchive(clients.find(c => c.code === code))}
                  lines={lines}
                  archiveOnly={selectedCode ? documentCount(selectedCode) > 0 : false}
                />
              </div>

          {/* ── Clients tab ──────────────────────────────────────────────── */}

      </Page>

      {/* ── Client panels ────────────────────────────────────────────────── */}
      <div className={'scrim' + (clientPanel ? ' open' : '')} onClick={closeClientPanel} />

      <div className={'new-inv-panel' + (clientPanel?.kind === 'new' ? ' open' : '')}>
        <div className="panel-slide-head">
          <div>
            <div className="panel-slide-title">Nouveau client</div>
            <div className="panel-slide-sub">Ajouter une entreprise que vous facturez</div>
          </div>
          <button className="icon-btn" onClick={closeClientPanel} aria-label="Fermer"><Icon name="x" size={18} /></button>
        </div>
        <form id="new-client-form" className="panel-body" onSubmit={handleAddClient}>
          <div className="form-group">
            <label className="form-label">Raison sociale</label>
            <input className="form-input" placeholder="ex. Faso Energy" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required />
          </div>
          <div className="form-group">
            <label className="form-label">Contact principal</label>
            <input className="form-input" placeholder="ex. Awa Bamba" value={form.contact} onChange={e => setForm(f => ({ ...f, contact: e.target.value }))} />
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Email</label>
              <input className="form-input" type="email" placeholder="contact@entreprise.bf" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
            </div>
            <div className="form-group">
              <label className="form-label">Téléphone</label>
              <input className="form-input" type="tel" placeholder="70 00 00 00" value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Ville</label>
              <input className="form-input" placeholder="Ouagadougou" value={form.city} onChange={e => setForm(f => ({ ...f, city: e.target.value }))} />
            </div>
            <div className="form-group">
              <label className="form-label">Pays</label>
              <select className="form-input" value={form.country} onChange={e => setForm(f => ({ ...f, country: e.target.value }))}>
                {OHADA_COUNTRY_NAMES.map(c => <option key={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Statut</label>
            <select className="form-input" value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value as ClientStatus }))}>
              <option value="active">Actif</option>
              <option value="lead">Prospect</option>
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Type de client</label>
            <ClientTypeSelect value={form.clientType ?? 'PM'} onChange={t => setForm(f => ({ ...f, clientType: t }))} />
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">{getFiscalIdLabel(form.country)} <span style={{ color: 'var(--color-text-tertiary)', fontWeight: 500 }}>{ifuHint(form.clientType)}</span></label>
              <input className="form-input" placeholder={form.country === 'Sénégal' ? '0123456789123' : form.country === 'Cameroun' ? 'M012345678901R' : '00012345 B'} value={form.ifu} onChange={e => setForm(f => ({ ...f, ifu: e.target.value }))} />
            </div>
            <div className="form-group">
              <label className="form-label">RCCM <span style={{ color: 'var(--color-text-tertiary)', fontWeight: 500 }}>— optionnel</span></label>
              <input className="form-input" placeholder="BF-OUA-2021-B-1234" value={form.rccm} onChange={e => setForm(f => ({ ...f, rccm: e.target.value }))} />
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Régime fiscal <span style={{ color: 'var(--color-text-tertiary)', fontWeight: 500 }}>— optionnel</span></label>
            <select className="form-input" value={form.taxRegime} onChange={e => setForm(f => ({ ...f, taxRegime: e.target.value }))}>
              <option value="">— Sélectionner —</option>
              <option value="RNI">RNI — Régime normal d’imposition (CA ≥ 50M F CFA)</option>
              <option value="RSI">RSI — Régime simplifié d’imposition (CA 15–50M F CFA)</option>
              <option value="CME">CME — Contribution des micro-entreprises (CA &lt; 15M F CFA)</option>
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Division fiscale <span style={{ color: 'var(--color-text-tertiary)', fontWeight: 500 }}>— optionnel</span></label>
            <FiscalDivisionSelect value={form.fiscalDivision} onChange={v => setForm(f => ({ ...f, fiscalDivision: v }))} />
          </div>
        </form>
        <div className="panel-footer">
          <button type="button" className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={closeClientPanel}>Annuler</button>
          <button type="submit" form="new-client-form" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }}><Icon name="check" size={15} />Ajouter</button>
        </div>
      </div>

      {editClient && (
        <ClientEditDialog
          key={editClient.code}
          name={editClient.name}
          initial={clientForm(editClient)}
          onSave={form => saveEdit(editClient, form)}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
