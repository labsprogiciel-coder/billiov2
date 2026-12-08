// The organisation's client KYB documents (PRO-176), loaded once for the
// Contacts page: its list needs every client's status, its record the details.
// Each action on a piece confirms with a green « Annuler » line in place (src/lib/record-lines.ts), no toast:
// « Marquer vérifiée », « Refuser » and « Remettre à vérifier » are done at once and « Annuler » sets the state back;
// « Supprimer », « Garder la fiche » and a value confirmed or corrected show at once but are sent once their line has
// run out (8 s, src/lib/use-deferred.ts): « Annuler » then simply brings the piece back as it was. Toasts are for
// errors only.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@/context/AppContext';
import {
  KYB_FILE_CHANGED_MESSAGE, KYB_READING_IN_PROGRESS_MESSAGE, KYB_VALUE_CHANGED_MESSAGE, clientDocumentUrl, correctKybValue, fetchClientDocuments,
  keepKybRecord, removeClientDocument, requestKybReading, setClientDocumentDates, setClientDocumentStatus, uploadClientDocument,
} from '@/lib/api/client-documents';
import { KYB_DOCS, KYB_FIELD_LABEL, type ClientDocument, type KybFieldKey, type KybValue } from '@/lib/kyb';
import { readingUnderWay } from '@/lib/kyb-panel';
import { useDeferred } from '@/lib/use-deferred';
import { KYB_LINES_AT, useRecordLines, type RecordLine } from '@/lib/record-lines';

export { KYB_LINES_AT };

export { readingUnderWay };

/** While a file just added is being read, the list is fetched again this often (for KYB_READING_WINDOW_MS). */
const READING_POLL_MS = 4000;


const DOC_LABEL = new Map(Object.values(KYB_DOCS).flat().map(d => [d.key, d.label]));
const docLabel = (d: ClientDocument) => DOC_LABEL.get(d.docType) ?? d.fileName;

/** An action that waits for its line before it is sent. */
type KybAction =
  | { kind: 'remove'; doc: ClientDocument; where: string }
  | { kind: 'keep'; doc: ClientDocument; before: ClientDocument; key: KybFieldKey; recordValue: string; readValue: string; where: string }
  | { kind: 'correct'; doc: ClientDocument; before: ClientDocument; key: KybFieldKey; value: KybValue; same: boolean; where: string };

const STATUS_DONE: Record<ClientDocument['status'], string> = {
  verified: 'Pièce vérifiée', rejected: 'Pièce refusée', pending: 'Pièce remise à vérifier',
};

export interface ClientDocumentsApi {
  docs: ClientDocument[];
  loading: boolean;
  /** Returns true when it worked; failures are shown as toasts. */
  upload: (input: { clientCode: string; docType: string; file: File; issuedOn?: string; expiresOn?: string }) => Promise<boolean>;
  /** `where`: the spot of the record its « Annuler » line shows on (KYB_LINES_AT by default). */
  setStatus: (doc: ClientDocument, status: ClientDocument['status'], where?: string) => Promise<boolean>;
  setDates: (doc: ClientDocument, dates: { issuedOn?: string; expiresOn?: string }) => Promise<boolean>;
  /** Gone from the list at once, deleted when its line runs out. */
  remove: (doc: ClientDocument, where?: string) => Promise<boolean>;
  open: (doc: ClientDocument) => Promise<void>;
  /** Confirms (same value) or corrects a value read on the document: shown at once, sent when its line runs out. */
  correct: (doc: ClientDocument, key: KybFieldKey, value: KybValue, where?: string) => Promise<boolean>;
  /** « Garder la fiche »: keeps the client record's value against the value read, for the whole team (sent when its line runs out). */
  keep: (doc: ClientDocument, key: KybFieldKey, recordValue: string, where?: string) => Promise<boolean>;
  /** The « Annuler » lines of the actions just taken (src/lib/record-lines.ts). */
  lines?: RecordLine[];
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

  // Actions waiting for their line: sent once it has run out (or when the page is left)
  const send = async (a: KybAction) => {
    if (a.kind === 'remove') {
      try { await removeClientDocument(orgId, a.doc); }
      catch (err) {
        // Still there: show it again
        changes.current += 1;
        setDocs(prev => (prev.some(x => x.id === a.doc.id) ? prev : [...prev, a.doc]));
        fail(err, 'Suppression');
      }
      return;
    }
    if (a.kind === 'keep') {
      // Bound to the file and the value read the user looked at; a late answer never brings back a replaced file
      try { putSameFile(a.doc, await keepKybRecord(a.doc.id, a.key, a.recordValue, a.readValue, a.doc.filePath)); }
      catch (err) {
        putSameFile(a.doc, a.before);
        if (err instanceof Error && [KYB_FILE_CHANGED_MESSAGE, KYB_READING_IN_PROGRESS_MESSAGE, KYB_VALUE_CHANGED_MESSAGE].includes(err.message)) refresh();
        fail(err, 'Garder la fiche');
      }
      return;
    }
    try { putSameFile(a.doc, await correctKybValue(a.doc.id, a.key, a.value, a.doc.filePath)); }
    catch (err) {
      putSameFile(a.doc, a.before);
      // the file was replaced since, or a reading runs (another tab): show the row as the database has it
      if (err instanceof Error && (err.message === KYB_FILE_CHANGED_MESSAGE || err.message === KYB_READING_IN_PROGRESS_MESSAGE)) refresh();
      fail(err, 'Correction');
    }
  };
  const waitingActions = useDeferred<KybAction>(a => { void send(a); });
  const seq = useRef(0);
  const later = (a: KybAction) => waitingActions.start(`${a.kind}:${a.doc.id}:${++seq.current}`, a);
  // Lines of the actions done at once
  const done = useRecordLines();

  const lines: RecordLine[] = [
    ...done.lines,
    ...waitingActions.pending.map(p => {
      const a = p.item;
      const label = docLabel(a.doc);
      const text = a.kind === 'remove' ? 'Pièce supprimée'
        : a.kind === 'keep' ? 'Fiche gardée'
          : a.same ? 'Information confirmée' : 'Information corrigée';
      const sub = a.kind === 'remove' ? label : `${KYB_FIELD_LABEL[a.key]} · ${label}`;
      return {
        id: `${p.key}:${p.n}`, clientCode: a.doc.clientCode, where: a.where, text, sub,
        countdown: waitingActions.countdownOf(p),
        onExpire: () => {},
        onUndo: () => {
          waitingActions.cancel(p);
          changes.current += 1;
          if (a.kind === 'remove') setDocs(prev => (prev.some(x => x.id === a.doc.id) ? prev : [...prev, a.doc]));
          else putSameFile(a.doc, a.before);
        },
      } satisfies RecordLine;
    }),
  ];

  return {
    docs, loading, readingLive, lines,
    upload: async input => {
      try { const d = await uploadClientDocument(orgId, input); started.current.set(d.id, Date.now()); put(d); showToast('Document ajouté : à vérifier'); return true; }
      catch (err) { return fail(err, 'Envoi du document'); }
    },
    setStatus: async (doc, status, where = KYB_LINES_AT) => {
      const before = doc.status;
      try {
        put(await setClientDocumentStatus(orgId, doc.id, status));
        done.push({
          clientCode: doc.clientCode, where, text: STATUS_DONE[status], sub: docLabel(doc),
          onUndo: async () => {
            try { put(await setClientDocumentStatus(orgId, doc.id, before)); }
            catch (err) { console.error('[clientDocuments] Annuler', err); throw new Error('l’état de la pièce n’a pas pu être remis.'); }
          },
        });
        return true;
      }
      catch (err) { return fail(err, 'Vérification'); }
    },
    setDates: async (doc, dates) => {
      try { put(await setClientDocumentDates(orgId, doc.id, dates)); return true; }
      catch (err) { return fail(err, 'Dates du document'); }
    },
    remove: async (doc, where = KYB_LINES_AT) => {
      changes.current += 1;
      setDocs(prev => prev.filter(x => x.id !== doc.id));
      later({ kind: 'remove', doc, where });
      return true;
    },
    correct: async (doc, key, value, where = KYB_LINES_AT) => {
      const same = (doc.readValues[key] ?? null) === value;
      // Shown as the database will have it: the value, set by the user (no doubt left)
      const next: ClientDocument = {
        ...doc,
        readValues: { ...doc.readValues, [key]: value },
        readFields: { ...doc.readFields, [key]: { ...doc.readFields[key], source: 'user', confidence: null, p_null: null, at: new Date().toISOString() } },
      };
      putSameFile(doc, next);
      later({ kind: 'correct', doc: next, before: doc, key, value, same, where });
      return true;
    },
    keep: async (doc, key, recordValue, where = KYB_LINES_AT) => {
      const meta = doc.readFields[key];
      const next: ClientDocument = meta
        ? { ...doc, readFields: { ...doc.readFields, [key]: { ...meta, kept: { value: recordValue, at: new Date().toISOString() } } } }
        : doc;
      putSameFile(doc, next);
      later({ kind: 'keep', doc: next, before: doc, key, recordValue, readValue: String(doc.readValues[key] ?? ''), where });
      return true;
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
