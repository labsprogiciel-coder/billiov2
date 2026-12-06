// The « Documents » of a client record (PRO-193): the Coffre's documents linked to the client, to its invoices or
// its quotes. Its KYB files listed under « Pièces KYB » are not repeated here; one its type no longer asks for (the
// client's type changed) stays here, read-only. A file dropped here is read by Billio and linked to this client
// (never matched to another record). « Ouvrir dans le Coffre » opens the Coffre filtered on the client.

import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import StatusPill from '@/components/sales/StatusPill';
import type { DocumentsApi } from '@/lib/use-documents';
import {
  DOC_KIND_LABEL, VAULT_ACCEPT, clientDocState, clientDocVia, fieldState, isImage,
  type VaultDocument,
} from '@/lib/vault';
import { fmt, fmtDate } from '@/data';

export interface ClientVaultProps {
  /** This client's documents, newest first (clientVaultDocuments). */
  docs: VaultDocument[];
  api: Pick<DocumentsApi, 'open' | 'uploadMany' | 'queued'>;
  /** « FAC-2026-0004 » for one of the client's invoices. */
  invoiceRef: (id: string) => string;
  /** Imports (members, accountants, admins; not observers). */
  writable: boolean;
  /** The Coffre filtered on the client, when the user may open the Coffre. */
  coffreUrl?: string;
}

export default function ClientVaultSection({ client, docs: all, api, invoiceRef, writable, coffreUrl, kybListed }: ClientVaultProps & {
  client: { code: string; name: string };
  /**
   * The ids of the client's KYB files (client_documents) listed under « Pièces KYB »: not repeated here. Undefined
   * (the KYB list not loaded yet): every KYB file is hidden, none flashes here before « Pièces KYB » takes it.
   */
  kybListed?: ReadonlySet<string>;
}) {
  const docs = all.filter(d => d.source !== 'kyb' || (kybListed !== undefined && !kybListed.has(d.id.replace(/^kyb:/, ''))));
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  // Imports in flight per client code: the hook's queue is shared by every client record (and the Coffre), so
  // « Lecture de N… » only shows on the record of the client the files are being attached to.
  const [importing, setImporting] = useState<Record<string, number>>({});
  const bump = (code: string, by: number) => setImporting(m => {
    const n = (m[code] ?? 0) + by;
    const next = { ...m };
    if (n > 0) next[code] = n; else delete next[code];
    return next;
  });
  const upload = (files: File[]) => {
    if (!files.length) return;
    const code = client.code;
    bump(code, 1);
    void api.uploadMany(files, { link: { key: 'clientCode', id: code } }).finally(() => bump(code, -1));
  };
  const importingHere = (importing[client.code] ?? 0) > 0 && api.queued > 0;

  const via = (d: VaultDocument) => {
    const v = clientDocVia(d, client.code);
    switch (v.key) {
      case 'kyb': return 'via Dossier KYB';
      case 'clientCode': return 'rattaché au client';
      case 'invoiceId': return `via ${invoiceRef(v.id)}`;
      case 'quoteId': return `via ${v.id}`;
    }
  };

  return (
    <section className="cr-section cr-vault">
      <div className="cr-vault-head">
        <h3>Documents <span className="cr-count">{docs.length}</span></h3>
        {writable && (
          <button type="button" className="btn btn-sm" onClick={() => input.current?.click()}>
            <Icon name="upload" size={13} ariaHidden />Ajouter
          </button>
        )}
        {coffreUrl && (
          <a
            className="btn btn-sm" href={coffreUrl}
            onClick={e => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              navigate(coffreUrl);
            }}
          >
            <Icon name="arrow-up-right" size={13} ariaHidden />Ouvrir dans le Coffre
          </a>
        )}
      </div>

      {docs.length === 0 ? <p className="dt-muted">Aucun document.</p> : (
        <ul className="cr-docs cr-vault-list">
          {docs.map(d => {
            const amount = fieldState(d, 'amount_ttc');
            const state = clientDocState(d);
            const day = d.docDate ?? (d.uploadedAt ? d.uploadedAt.slice(0, 10) : '');
            return (
              <li key={d.id}>
                <span className={`cr-vault-ico${d.source === 'kyb' ? ' kyb' : ''}`}>
                  <Icon name={isImage(d.mimeType) ? 'photo' : 'file-text'} size={14} ariaHidden />
                </span>
                <button type="button" className="dt-linkcell cr-vault-title" title={d.fileName} onClick={() => { void api.open(d); }}>
                  {d.title || d.fileName}
                </button>
                <span className="cr-doc-date">{day ? fmtDate(day) : ''}</span>
                {d.amountTtc === undefined ? <span className="cr-doc-amt dt-muted">—</span> : (
                  <span className={`cr-doc-amt vault-amount${amount === 'ocr-check' ? ' check' : ''}`}>
                    {(amount === 'ocr' || amount === 'ocr-check') && <Icon name="sparkles" size={12} className="ai-mark" ariaHidden />}
                    {fmt(d.amountTtc)}
                  </span>
                )}
                <span className="cr-vault-sub">
                  <span className="dt-tag">{DOC_KIND_LABEL[d.kind]}</span>
                  <span>{via(d)}</span>
                  {state && <StatusPill label={state.label} tone={state.tone} />}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {writable && (
        <div
          className={`cr-vault-drop${over ? ' over' : ''}`}
          onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!over) setOver(true); }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
          onDrop={e => { e.preventDefault(); setOver(false); upload(Array.from(e.dataTransfer.files ?? [])); }}
        >
          <Icon name="sparkles" size={14} className="ai-mark" ariaHidden />
          <span>
            {importingHere
              ? <span role="status">Lecture de {api.queued} document{api.queued > 1 ? 's' : ''}…</span>
              : <>Glissez un fichier ici : Billio le lit et le rattache à <b>{client.name}</b></>}
          </span>
          <input
            ref={input} type="file" multiple accept={VAULT_ACCEPT} hidden
            onChange={e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; upload(files); }}
          />
        </div>
      )}
    </section>
  );
}
