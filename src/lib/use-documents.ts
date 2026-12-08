// The Coffre's documents (PRO-193) for its page: the vault's own documents and, read-only, the KYB files of the
// clients the user can see (client_documents, PRO-176). Importing runs a queue per file: store it, have it read
// by the Worker, then link it to the one record it clearly belongs to (matchDocument), with the user's rights.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/context/AppContext';
import {
  documentUrl, fetchDocument, fetchDocuments, fetchTrash, requestReading, restoreDocument, subscribeDocuments,
  trashDocument, updateDocument, uploadDocument,
} from '@/lib/api/documents';
import type { TrashedDocument } from '@/lib/vault-trash';
import { clientDocumentUrl, fetchClientDocuments } from '@/lib/api/client-documents';
import { fetchSupplierBills } from '@/lib/api/accounting';
import { KYB_DOCS, type ClientDocument } from '@/lib/kyb';
import type { SupplierBill } from '@/lib/accounting-data';
import {
  LINK_COLUMN, correctionPatch, isUnlinked, kybToVault, linkAfterReading, linkPatch, parseFieldInput, vaultFileError,
  type DocumentPatch, type FieldKey, type LinkKey, type MatchContext, type VaultDocument, type VaultLink,
} from '@/lib/vault';

export interface DocumentsApi {
  /** Vault documents first (newest first), then the KYB files. */
  docs: VaultDocument[];
  loading: boolean;
  failed: boolean;
  reload: () => void;
  /** Supplier bills of the organisation, for the « Rattaché à » labels ([] without the accounting tables). */
  supplierBills: SupplierBill[];
  /**
   * Imports files one after the other; one toast sums it up. With `link`, each file is linked to that record
   * from the start (an import from a client record) and never matched to another one.
   */
  uploadMany: (files: File[], opts?: UploadOptions) => Promise<void>;
  /** Number of files of the current import still being processed. */
  queued: number;
  /**
   * Corrects one value from what the user typed. Returns true when saved. `silent`: no « Correction
   * enregistrée » toast (the Coffre's row shows it in place); a refusal still says why.
   */
  correct: (doc: VaultDocument, key: FieldKey, raw: string, opts?: { silent?: boolean }) => Promise<boolean>;
  /** `silent`: no « Document rattaché » toast (the Coffre's row turns into a green line instead). */
  link: (doc: VaultDocument, link: VaultLink, opts?: { silent?: boolean }) => Promise<boolean>;
  unlink: (doc: VaultDocument, key: LinkKey) => Promise<boolean>;
  /** Runs the automatic reading again. */
  reread: (doc: VaultDocument) => Promise<boolean>;
  /**
   * « Supprimer »: puts the document in the trash for 15 days (owners and admins). Returns it as it is
   * there, or null when it failed (the reason is shown).
   */
  trash: (doc: VaultDocument) => Promise<TrashedDocument | null>;
  /** Takes a document back from the trash. Throws with the French reason (for « Annuler »). */
  restore: (doc: VaultDocument) => Promise<VaultDocument>;
  /** The trash (owners and admins, with `trash: true`), newest first; null when it isn't read. */
  trashed: TrashedDocument[] | null;
  /** A fresh signed URL (1 min) for the preview. */
  url: (doc: VaultDocument) => Promise<string>;
  /** Opens the file in a new tab, or saves it. */
  open: (doc: VaultDocument, download?: boolean) => Promise<void>;
}

export interface UploadOptions { link?: VaultLink }

export interface DocumentsOptions {
  /**
   * The KYB files when the page has them already (the Contacts page, useClientDocuments): they aren't fetched
   * a second time. Left out, the hook fetches them (the Coffre).
   */
  kyb?: ClientDocument[];
  /** false: no supplier bills (they only label links and match imports of the Coffre). Default true. */
  supplierBills?: boolean;
  /** false: nothing is fetched (the organisation's plan has no Coffre). Default true. */
  enabled?: boolean;
  /** true: also read the trash (the Coffre, for owners and admins). Default false. */
  trash?: boolean;
}

const kybLabel = (docType: string) =>
  Object.values(KYB_DOCS).flat().find(d => d.key === docType)?.label ?? 'Document KYB';

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

export function useDocuments(opts: DocumentsOptions = {}): DocumentsApi {
  const { orgId, showToast, invoices, clients, clientsMap } = useApp();
  const enabled = opts.enabled ?? true;
  const ownKyb = opts.kyb === undefined;
  const withBills = opts.supplierBills ?? true;
  const [vault, setVault] = useState<VaultDocument[]>([]);
  const [fetchedKyb, setKyb] = useState<ClientDocument[]>([]);
  const kyb = opts.kyb ?? fetchedKyb;
  const [supplierBills, setSupplierBills] = useState<SupplierBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [queued, setQueued] = useState(0);
  const [seq, setSeq] = useState(0);
  const withTrash = !!opts.trash;
  const [trashed, setTrashed] = useState<TrashedDocument[] | null>(null);

  useEffect(() => {
    if (!orgId || !enabled) return;
    let live = true;
    Promise.all([
      fetchDocuments(orgId),
      // The KYB files and the supplier bills are extras: the Coffre opens without them
      ownKyb
        ? fetchClientDocuments(orgId).catch(err => { console.warn('[documents] KYB files not read:', err); return [] as ClientDocument[]; })
        : Promise.resolve([] as ClientDocument[]),
      withBills
        ? fetchSupplierBills(orgId).catch(err => { console.warn('[documents] supplier bills not read:', err); return [] as SupplierBill[]; })
        : Promise.resolve([] as SupplierBill[]),
    ])
      .then(([d, k, b]) => { if (live) { setVault(d); setKyb(k); setSupplierBills(b); setFailed(false); } })
      .catch(err => { console.error('[fetchDocuments]', err); if (live) setFailed(true); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [orgId, seq, enabled, ownKyb, withBills]);

  // The trash is an extra too: the Coffre opens without it (no « Corbeille » chip then)
  useEffect(() => {
    if (!orgId || !enabled || !withTrash) return;
    let live = true;
    fetchTrash(orgId)
      .then(t => { if (live) setTrashed(t); })
      .catch(err => { console.warn('[documents] trash not read:', err); if (live) setTrashed(null); });
    return () => { live = false; };
  }, [orgId, seq, enabled, withTrash]);

  const put = useCallback((d: VaultDocument) => setVault(prev => {
    const i = prev.findIndex(x => x.id === d.id);
    return i >= 0 ? prev.map((x, j) => (j === i ? d : x)) : [d, ...prev];
  }), []);
  const drop = useCallback((id: string) => setVault(prev => prev.filter(x => x.id !== id)), []);

  // The Worker writes the reading in the background: follow the table live
  useEffect(() => {
    if (!orgId || !enabled) return;
    return subscribeDocuments(orgId, c => (c.type === 'delete' ? drop(c.id) : put(c.doc)));
  }, [orgId, enabled, put, drop]);

  const fail = useCallback((err: unknown, what: string) => {
    console.error(`[documents] ${what}`, err);
    showToast(err instanceof Error && err.message ? err.message : `${what} : une erreur est survenue. Veuillez réessayer.`, true);
    return false;
  }, [showToast]);

  // Latest context for the import queue (it outlives renders)
  const ctxRef = useRef<MatchContext>({ invoices: [], clients: [], supplierBills: [] });
  useEffect(() => {
    ctxRef.current = {
      invoices: invoices.map(i => ({ id: i.id, number: i.number, client: i.client })),
      clients: clients.map(c => ({ code: c.code, name: c.name, ifu: c.ifu })),
      supplierBills: supplierBills.map(b => ({ id: b.id, piece: b.piece, htAmount: b.htAmount, tvaAmount: b.tvaAmount })),
    };
  }, [invoices, clients, supplierBills]);

  /**
   * Reads a stored document, then links it when one record clearly fits (not when it was imported for a given
   * record: `imported`). Returns the document as it ends.
   */
  const readAndLink = useCallback(async (doc: VaultDocument, imported?: VaultLink): Promise<VaultDocument> => {
    put({ ...doc, readStatus: 'reading', readAt: new Date().toISOString() });
    let read: VaultDocument | null = null;
    try {
      await requestReading(doc.id);
    } finally {
      read = await fetchDocument(orgId, doc.id).catch(() => null);
      put(read ?? { ...doc, readStatus: doc.readStatus === 'reading' ? 'pending' : doc.readStatus });
    }
    if (!read) return doc;
    const match = linkAfterReading(read, ctxRef.current, imported);
    if (match) {
      const linked = await updateDocument(orgId, read.id, linkPatch(match)).catch(err => { console.warn('[documents] link not saved', err); return undefined; });
      if (linked) { put(linked); return linked; }
    }
    return read;
  }, [orgId, put]);

  const uploadMany = useCallback(async (files: File[], { link }: UploadOptions = {}) => {
    if (!files.length) return;
    const rejected: string[] = [];
    const valid = files.filter(f => {
      const e = vaultFileError(f);
      if (e) rejected.push(`${f.name} : ${e}`);
      return !e;
    });
    setQueued(q => q + valid.length);
    let read = 0, toCheck = 0, unread = 0, linked = 0;
    const errors: string[] = [...rejected];
    for (const file of valid) {
      try {
        const stored = await uploadDocument(orgId, file, link);
        try {
          const done = await readAndLink(stored, link);
          if (done.readStatus === 'read') read++;
          else if (done.readStatus === 'to_check') toCheck++;
          else unread++;
          if (!isUnlinked(done)) linked++;
        } catch (err) {
          unread++;
          errors.push(`${file.name} : ${err instanceof Error && err.message ? err.message : 'lecture impossible'}`);
        }
      } catch (err) {
        errors.push(`${file.name} : ${err instanceof Error && err.message ? err.message : 'envoi impossible'}`);
      } finally {
        setQueued(q => q - 1);
      }
    }
    const stored = read + toCheck + unread;
    const parts: string[] = [];
    if (stored) {
      parts.push(`${plural(stored, 'document importé', 'documents importés')}`);
      const detail = [
        read && `${read} lu${read > 1 ? 's' : ''}`,
        toCheck && `${toCheck} à vérifier`,
        unread && `${unread} non lu${unread > 1 ? 's' : ''}`,
        linked && `${linked} rattaché${linked > 1 ? 's' : ''}`,
      ].filter(Boolean).join(', ');
      if (detail) parts[0] += ` : ${detail}`;
    }
    if (errors.length) parts.push(errors.length === 1 ? errors[0]! : `${errors.length} fichiers refusés (${errors[0]}…)`);
    showToast(parts.join(' · ') || 'Aucun document importé', errors.length > 0 && stored === 0);
  }, [orgId, readAndLink, showToast]);

  const save = useCallback(async (doc: VaultDocument, patch: DocumentPatch, what: string): Promise<boolean> => {
    try {
      const next = await updateDocument(orgId, doc.id, patch);
      if (next) put(next); else drop(doc.id);
      return true;
    } catch (err) {
      return fail(err, what);
    }
  }, [orgId, put, drop, fail]);

  const docs = useMemo(() => [
    ...vault,
    // KYB files only of the clients the user can see (the clients list is already filtered by RLS)
    ...kyb.filter(k => clientsMap[k.clientCode]).map(k => kybToVault(k, kybLabel(k.docType))),
  ], [vault, kyb, clientsMap]);

  return {
    docs, loading, failed, supplierBills, queued,
    reload: () => { setLoading(true); setSeq(s => s + 1); },
    uploadMany,
    correct: async (doc, key, raw, { silent } = {}) => {
      const parsed = parseFieldInput(key, raw);
      if ('error' in parsed) { showToast(parsed.error, true); return false; }
      const ok = await save(doc, correctionPatch(doc, key, parsed.value), 'Correction');
      if (ok && !silent) showToast('Correction enregistrée');
      return ok;
    },
    link: async (doc, link, { silent } = {}) => {
      const ok = await save(doc, linkPatch(link), 'Rattachement');
      if (ok && !silent) showToast('Document rattaché');
      return ok;
    },
    unlink: async (doc, key) => save(doc, { [LINK_COLUMN[key]]: null } as DocumentPatch, 'Rattachement'),
    reread: async doc => {
      try {
        const done = await readAndLink(doc);
        showToast(done.readStatus === 'read' ? 'Document lu' : done.readStatus === 'to_check' ? 'Document lu : à vérifier' : 'Le document n’a pas pu être lu');
        return true;
      } catch (err) {
        return fail(err, 'Lecture');
      }
    },
    trashed,
    trash: async doc => {
      try {
        const deletedAt = await trashDocument(orgId, doc.id);
        const gone: TrashedDocument = { ...doc, deletedAt };
        drop(doc.id);
        setTrashed(prev => (prev ? [gone, ...prev.filter(x => x.id !== doc.id)] : prev));
        return gone;
      } catch (err) {
        fail(err, 'Suppression');
        return null;
      }
    },
    restore: async doc => {
      let back: VaultDocument;
      try {
        back = await restoreDocument(orgId, doc.id);
      } catch (err) {
        console.error('[documents] restore', err);
        throw new Error(err instanceof Error && err.message ? err.message : 'Le document n’a pas été restauré. Réessayez.');
      }
      put(back);
      setTrashed(prev => (prev ? prev.filter(x => x.id !== doc.id) : prev));
      return back;
    },
    url: async doc => {
      if (doc.source === 'kyb') {
        return clientDocumentUrl({ id: doc.id, clientCode: doc.links.clientCode ?? '', docType: '', filePath: doc.filePath, fileName: doc.fileName, status: 'pending' });
      }
      return documentUrl(doc.filePath);
    },
    open: async (doc, download) => {
      // The tab opens within the click's activation window, so pop-up blockers let it through; it gets the file
      // once the link arrives. (window.open with 'noopener' always returns null, so it can't be used here.)
      const tab = download ? null : window.open('', '_blank');
      try {
        // A download asks Storage for Content-Disposition: attachment (the `download` attribute is ignored cross-origin)
        const url = doc.source === 'kyb'
          ? await clientDocumentUrl(
            { id: doc.id, clientCode: doc.links.clientCode ?? '', docType: '', filePath: doc.filePath, fileName: doc.fileName, status: 'pending' },
            download ? doc.fileName : undefined,
          )
          : await documentUrl(doc.filePath, download ? doc.fileName : undefined);
        if (download) {
          const a = document.createElement('a');
          a.href = url; a.download = doc.fileName; a.rel = 'noopener';
          document.body.appendChild(a); a.click(); a.remove();
        } else if (tab) {
          tab.opener = null;
          tab.location.href = url;
        } else {
          window.location.assign(url);
        }
      } catch (err) {
        tab?.close();
        fail(err, 'Ouverture du fichier');
      }
    },
  };
}
