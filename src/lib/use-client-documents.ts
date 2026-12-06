// The organisation's client KYB documents (PRO-176), loaded once for the
// Contacts page: its list needs every client's status, its record the details.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@/context/AppContext';
import {
  KYB_FILE_CHANGED_MESSAGE, KYB_READING_IN_PROGRESS_MESSAGE, KYB_VALUE_CHANGED_MESSAGE, clientDocumentUrl, correctKybValue, fetchClientDocuments,
  keepKybRecord, removeClientDocument, requestKybReading, setClientDocumentDates, setClientDocumentStatus, uploadClientDocument,
} from '@/lib/api/client-documents';
import type { ClientDocument, KybFieldKey, KybValue } from '@/lib/kyb';
import { readingUnderWay } from '@/lib/kyb-panel';

export { readingUnderWay };

/** While a file just added is being read, the list is fetched again this often (for KYB_READING_WINDOW_MS). */
const READING_POLL_MS = 4000;

export interface ClientDocumentsApi {
  docs: ClientDocument[];
  loading: boolean;
  /** Returns true when it worked; failures are shown as toasts. */
  upload: (input: { clientCode: string; docType: string; file: File; issuedOn?: string; expiresOn?: string }) => Promise<boolean>;
  setStatus: (doc: ClientDocument, status: ClientDocument['status']) => Promise<boolean>;
  setDates: (doc: ClientDocument, dates: { issuedOn?: string; expiresOn?: string }) => Promise<boolean>;
  remove: (doc: ClientDocument) => Promise<boolean>;
  open: (doc: ClientDocument) => Promise<void>;
  /** Confirms (same value) or corrects a value read on the document. */
  correct: (doc: ClientDocument, key: KybFieldKey, value: KybValue) => Promise<boolean>;
  /** « Garder la fiche »: keeps the client record's value against the value read, for the whole team. */
  keep: (doc: ClientDocument, key: KybFieldKey, recordValue: string) => Promise<boolean>;
  /** Starts the automatic reading of the document again (after a failure, or one that never ran). */
  reread: (doc: ClientDocument) => Promise<boolean>;
  /** Whether the document is being read right now (counting the readings this page started on its own clock). */
  readingLive: (doc: ClientDocument) => boolean;
}

export function useClientDocuments(): ClientDocumentsApi {
  const { orgId, showToast } = useApp();
  const [docs, setDocs] = useState<ClientDocument[]>([]);
  const [loading, setLoading] = useState(true);
  // When this page started a reading (upload, « Relancer »), on this browser's clock: a server clock behind it
  // does not end the wait early
  const started = useRef(new Map<string, number>());
  // Bumped on every local change, so a fetch started before it cannot bring the old rows back
  const changes = useRef(0);
  const readingLive = useCallback((d: ClientDocument) => readingUnderWay(d, Date.now(), started.current.get(d.id)), []);

  useEffect(() => {
    if (!orgId) return;
    let live = true;
    fetchClientDocuments(orgId)
      .then(d => { if (live) setDocs(d); })
      .catch(err => console.error('[fetchClientDocuments]', err))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [orgId]);

  // The reading of a new file runs in the background (uploadClientDocument): fetch again until it is done (a failed
  // fetch is tried again at the next tick, as long as the reading may still be under way)
  const waiting = docs.some(readingLive);
  const [pollFailures, setPollFailures] = useState(0);
  useEffect(() => {
    if (!orgId || !waiting) return;
    let live = true;
    const t = setTimeout(() => {
      fetchClientDocuments(orgId)
        .then(d => { if (live) setDocs(d); })
        .catch(err => { console.error('[fetchClientDocuments]', err); if (live) setPollFailures(n => n + 1); });
    }, READING_POLL_MS);
    return () => { live = false; clearTimeout(t); };
  }, [orgId, waiting, docs, pollFailures]);

  const put = (d: ClientDocument) => { changes.current += 1; setDocs(prev => {
    const i = prev.findIndex(x => x.id === d.id || (x.clientCode === d.clientCode && x.docType === d.docType));
    return i >= 0 ? prev.map((x, j) => j === i ? d : x) : [...prev, d];
  }); };
  /** Replaces a row only while it still holds the same file (a late answer never brings back a replaced file). */
  const putSameFile = (doc: ClientDocument, next: ClientDocument) => {
    changes.current += 1;
    setDocs(prev => prev.map(x => (x.id === doc.id && x.filePath === doc.filePath ? next : x)));
  };
  /** The list as the database has it, unless something changed here meanwhile. */
  const refresh = () => {
    const at = changes.current;
    fetchClientDocuments(orgId).then(d => { if (changes.current === at) setDocs(d); }).catch(err => console.error('[fetchClientDocuments]', err));
  };
  const fail = useCallback((err: unknown, what: string) => {
    console.error(`[clientDocuments] ${what}`, err);
    showToast(err instanceof Error && err.message ? err.message : `${what} : une erreur est survenue. Veuillez réessayer.`, true);
    return false;
  }, [showToast]);

  return {
    docs, loading, readingLive,
    upload: async input => {
      try { const d = await uploadClientDocument(orgId, input); started.current.set(d.id, Date.now()); put(d); showToast('Document ajouté : à vérifier'); return true; }
      catch (err) { return fail(err, 'Envoi du document'); }
    },
    setStatus: async (doc, status) => {
      try { put(await setClientDocumentStatus(orgId, doc.id, status)); showToast(status === 'verified' ? 'Document vérifié' : status === 'rejected' ? 'Document refusé' : 'Document remis à vérifier'); return true; }
      catch (err) { return fail(err, 'Vérification'); }
    },
    setDates: async (doc, dates) => {
      try { put(await setClientDocumentDates(orgId, doc.id, dates)); return true; }
      catch (err) { return fail(err, 'Dates du document'); }
    },
    remove: async doc => {
      try { await removeClientDocument(orgId, doc); changes.current += 1; setDocs(prev => prev.filter(x => x.id !== doc.id)); showToast('Document supprimé'); return true; }
      catch (err) { return fail(err, 'Suppression'); }
    },
    correct: async (doc, key, value) => {
      const same = (doc.readValues[key] ?? null) === value;
      try { put(await correctKybValue(doc.id, key, value, doc.filePath)); showToast(same ? 'Information confirmée' : 'Information corrigée'); return true; }
      catch (err) {
        // the file was replaced since, or a reading runs (another tab): show the row as the database has it
        if (err instanceof Error && (err.message === KYB_FILE_CHANGED_MESSAGE || err.message === KYB_READING_IN_PROGRESS_MESSAGE)) refresh();
        return fail(err, 'Correction');
      }
    },
    keep: async (doc, key, recordValue) => {
      // Bound to the file and the value read the user looked at; a late answer never brings back a replaced file
      try { putSameFile(doc, await keepKybRecord(doc.id, key, recordValue, String(doc.readValues[key] ?? ''), doc.filePath)); showToast('Fiche gardée'); return true; }
      catch (err) {
        if (err instanceof Error && [KYB_FILE_CHANGED_MESSAGE, KYB_READING_IN_PROGRESS_MESSAGE, KYB_VALUE_CHANGED_MESSAGE].includes(err.message)) refresh();
        return fail(err, 'Garder la fiche');
      }
    },
    reread: async doc => {
      started.current.set(doc.id, Date.now());
      putSameFile(doc, { ...doc, readStatus: 'reading', readError: undefined });
      try {
        const r = await requestKybReading(doc.id);
        putSameFile(doc, { ...doc, readStatus: r.status, readValues: r.values, readFields: r.fields, readError: undefined });
        // The database may also have filled the piece's dates from the reading
        refresh();
        return true;
      } catch (err) {
        // Not necessarily a failed reading (another tab started it, the file was replaced, the network…): the row as
        // it was until the database says how it is
        started.current.delete(doc.id);
        putSameFile(doc, doc);
        refresh();
        return fail(err, 'Lecture du document');
      }
    },
    open: async doc => {
      try {
        // Within the click's activation window, so pop-up blockers let it through
        const url = await clientDocumentUrl(doc);
        if (!window.open(url, '_blank', 'noopener')) window.location.assign(url);
      } catch (err) {
        fail(err, 'Ouverture du fichier');
      }
    },
  };
}
