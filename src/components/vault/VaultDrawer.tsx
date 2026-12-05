// The preview of a Coffre document (PRO-193): the file itself, what was read on it (violet AI style, each value
// a click away from a correction), what it is linked to, and the file actions. KYB files of clients are read-only.

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import DrawerPanel from '@/components/accounting/DrawerPanel';
import Icon from '@/components/Icon';
import StatusPill from '@/components/sales/StatusPill';
import ReadField from '@/components/vault/ReadField';
import { fmt, fmtDate } from '@/data';
import type { DocumentsApi } from '@/lib/use-documents';
import {
  DOC_KIND_LABEL, FIELD_LABEL, canReread, docLinks, fieldState, fieldValue, isImage, isPdf, isStaleReading, linkLabel, readStateLabel,
  readStateTone, type FieldKey, type LinkLabelContext, type VaultDocument, type VaultLink,
} from '@/lib/vault';

interface VaultDrawerProps {
  doc: VaultDocument;
  api: DocumentsApi;
  writable: boolean;
  deletable: boolean;
  labels: LinkLabelContext;
  /** What « + Rattacher » offers. */
  clients: { code: string; name: string }[];
  invoices: { id: string; ref: string; clientName: string }[];
  onDelete: () => void;
  onClose: () => void;
}

const amount = (n?: number) => (n === undefined ? '' : `${fmt(n)} F`);

export default function VaultDrawer({ doc, api, writable, deletable, labels, clients, invoices, onDelete, onClose }: VaultDrawerProps) {
  const kyb = doc.source === 'kyb';
  const editable = writable && !kyb;
  const [url, setUrl] = useState<string | null>(null);
  const [urlFailed, setUrlFailed] = useState(false);
  const [rereading, setRereading] = useState(false);

  // A fresh signed URL each time the drawer opens (they last a minute)
  const { url: getUrl } = api;
  useEffect(() => {
    let live = true;
    getUrl(doc)
      .then(u => { if (live) setUrl(u); })
      .catch(err => { console.warn('[vault] preview', err); if (live) setUrlFailed(true); });
    return () => { live = false; };
    // the file of a document never changes: only its id matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, doc.filePath]);

  const field = (key: FieldKey, display: string, initial: string, input: 'text' | 'date' | 'amount' | 'kind') => (
    <ReadField
      key={key}
      label={FIELD_LABEL[key]}
      display={display}
      state={fieldState(doc, key)}
      meta={doc.fields[key]}
      initial={initial}
      input={input}
      editable={editable}
      onSave={raw => api.correct(doc, key, raw)}
    />
  );
  const text = (key: FieldKey) => String(fieldValue(doc, key) ?? '');
  const reading = doc.readStatus === 'reading' && !isStaleReading(doc);
  // not read yet, failed, unreadable, or a reading that never finished
  const unread = canReread(doc);

  return (
    <DrawerPanel
      open
      onClose={onClose}
      title={doc.title || doc.fileName}
      subtitle={kyb
        ? `Dossier KYB · ${labels.clients[doc.links.clientCode ?? '']?.name ?? doc.links.clientCode ?? ''}`
        : `${DOC_KIND_LABEL[doc.kind]} · ajouté${doc.uploadedByName ? ` par ${doc.uploadedByName}` : ''}${doc.uploadedAt ? ` le ${fmtDate(doc.uploadedAt.slice(0, 10))}` : ''}`}
    >
      <div className="vault-preview">
        {urlFailed ? (
          <div className="vault-preview-empty"><Icon name="file-text" size={22} ariaHidden />Aperçu indisponible</div>
        ) : !url ? (
          <div className="vault-preview-empty">Chargement de l’aperçu…</div>
        ) : isPdf(doc.mimeType) ? (
          <iframe className="vault-preview-frame" src={url} title={`Aperçu de ${doc.fileName}`} />
        ) : isImage(doc.mimeType) ? (
          <img className="vault-preview-img" src={url} alt={`Aperçu de ${doc.fileName}`} />
        ) : (
          <div className="vault-preview-empty"><Icon name="file-text" size={22} ariaHidden />{doc.fileName}</div>
        )}
      </div>

      {kyb ? (
        <div className="vault-section">
          <p className="vault-note">
            Pièce du dossier KYB du client{doc.docDate ? `, émise le ${fmtDate(doc.docDate)}` : ''}. Elle se gère depuis sa fiche.
          </p>
          {doc.links.clientCode && (
            <Link className="btn btn-sm" to={`/contacts?client=${encodeURIComponent(doc.links.clientCode)}`}>
              <Icon name="user" size={14} ariaHidden />Voir la fiche client
            </Link>
          )}
        </div>
      ) : (
        <>
          <div className="vault-status">
            <StatusPill label={readStateLabel(doc)} tone={readStateTone(doc)} />
            {doc.readStatus === 'failed' && doc.readError && <span className="dt-muted vault-status-note">{doc.readError}</span>}
            {editable && unread && (
              <button
                type="button" className="btn btn-sm" disabled={rereading}
                onClick={async () => { setRereading(true); await api.reread(doc); setRereading(false); }}
              >
                <Icon name="refresh" size={13} ariaHidden />{rereading ? 'Lecture…' : 'Relancer la lecture'}
              </button>
            )}
          </div>

          <section className="vault-read" aria-label="Lu sur le document">
            <div className="vault-read-head">
              <Icon name="sparkles" size={14} className="ai-mark" ariaHidden />
              Lu sur le document
              {reading && <span className="dt-muted"> · lecture en cours…</span>}
            </div>
            {doc.readStatus === 'pending' && !Object.keys(doc.fields).length && (
              <p className="vault-note">Ce document n’a pas encore été lu.</p>
            )}
            <div className="vault-read-grid">
              {field('kind', doc.fields.kind ? DOC_KIND_LABEL[doc.kind] : '', doc.kind, 'kind')}
              {field('supplier_name', text('supplier_name'), text('supplier_name'), 'text')}
              {field('supplier_ifu', text('supplier_ifu'), text('supplier_ifu'), 'text')}
              {field('doc_number', text('doc_number'), text('doc_number'), 'text')}
              {field('doc_date', doc.docDate ? fmtDate(doc.docDate) : '', doc.docDate ?? '', 'date')}
              {field('amount_ht', amount(doc.amountHt), doc.amountHt === undefined ? '' : String(doc.amountHt), 'amount')}
              {field('amount_tva', amount(doc.amountTva), doc.amountTva === undefined ? '' : String(doc.amountTva), 'amount')}
              {field('amount_ttc', amount(doc.amountTtc), doc.amountTtc === undefined ? '' : String(doc.amountTtc), 'amount')}
            </div>
            {editable && <p className="vault-read-foot">Une valeur mal lue ? Cliquez dessus pour la corriger.</p>}
          </section>

          <LinksSection doc={doc} api={api} editable={editable} labels={labels} clients={clients} invoices={invoices} />
        </>
      )}

      <div className="vault-footer">
        {deletable && !kyb && (
          <button type="button" className="btn btn-sm btn-ghost btn-danger" onClick={onDelete}>
            <Icon name="trash" size={14} ariaHidden />Supprimer
          </button>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-sm" onClick={() => api.open(doc)}>
          <Icon name="external-link" size={14} ariaHidden />Ouvrir en grand
        </button>
        <button type="button" className="btn btn-sm" onClick={() => api.open(doc, true)}>
          <Icon name="download" size={14} ariaHidden />Télécharger
        </button>
      </div>
    </DrawerPanel>
  );
}

function LinksSection({ doc, api, editable, labels, clients, invoices }: Pick<VaultDrawerProps, 'doc' | 'api' | 'labels' | 'clients' | 'invoices'> & { editable: boolean }) {
  const links = docLinks(doc);
  const [picking, setPicking] = useState(false);
  const [kind, setKind] = useState<'clientCode' | 'invoiceId'>('clientCode');
  const [target, setTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const options = kind === 'clientCode'
    ? clients.map(c => ({ id: c.code, label: c.name }))
    : invoices.map(i => ({ id: i.id, label: `${i.ref} · ${i.clientName}` }));

  const save = async () => {
    if (!target) return;
    setSaving(true);
    const ok = await api.link(doc, { key: kind, id: target } as VaultLink);
    setSaving(false);
    if (ok) { setPicking(false); setTarget(''); }
  };

  return (
    <section className="vault-section" aria-label="Rattaché à">
      <div className="vault-section-title">Rattaché à</div>
      <div className="vault-links">
        {links.length === 0 && <span className="vault-unlinked">Non rattaché</span>}
        {links.map(l => (
          <span key={l.key} className="vault-chip">
            <Icon name="paperclip" size={12} ariaHidden />
            {linkLabel(l.key, l.id, labels)}
            {editable && (
              <button type="button" className="vault-chip-x" aria-label={`Détacher : ${linkLabel(l.key, l.id, labels)}`} onClick={() => api.unlink(doc, l.key)}>
                <Icon name="x" size={11} ariaHidden />
              </button>
            )}
          </span>
        ))}
        {editable && !picking && (
          <button type="button" className="vault-chip add" onClick={() => setPicking(true)}>
            <Icon name="plus" size={12} ariaHidden />Rattacher
          </button>
        )}
      </div>
      {picking && (
        <div className="vault-link-pick">
          <select className="form-input" aria-label="Rattacher à" value={kind} onChange={e => { setKind(e.target.value as 'clientCode' | 'invoiceId'); setTarget(''); }}>
            <option value="clientCode">Un client</option>
            <option value="invoiceId">Une facture</option>
          </select>
          <select className="form-input" aria-label={kind === 'clientCode' ? 'Client' : 'Facture'} value={target} onChange={e => setTarget(e.target.value)}>
            <option value="">{kind === 'clientCode' ? 'Choisir un client…' : 'Choisir une facture…'}</option>
            {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          <div className="vault-field-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={!target || saving} onClick={save}>{saving ? 'Rattachement…' : 'Rattacher'}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setPicking(false); setTarget(''); }}>Annuler</button>
          </div>
        </div>
      )}
    </section>
  );
}
