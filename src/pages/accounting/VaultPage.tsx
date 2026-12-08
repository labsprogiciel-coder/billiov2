// Comptabilité › Coffre (PRO-193): the organisation's documents in one place. Files dropped here are read
// automatically (Workers AI, worker/documents.ts), then linked to the record they clearly belong to; a value read
// with a low confidence is flagged « à vérifier ». Clients' KYB files show read-only.
// Members only get their own documents and those of their records (RLS), so they have no team switch.
// ?client=CODE (« Ouvrir dans le Coffre » of a client record) shows only that client's documents.
//
// Lot 4, board « Coffre » (« ce qui reste à traiter d’abord »):
//   * three cards with their « sur quoi » line: À vérifier, Non rattachés (both filters), Ajoutés ce mois
//     (with the change against last month);
//   * chips whose counters are the filters: Tous, À vérifier (n), Non rattachés (n), the types, Corbeille (n);
//   * the table grouped: « À traiter » (to check, then unlinked) first, then « Traités », by date;
//   * the doubtful value highlighted in its cell and corrected there (Entrée = valider, Échap = annuler);
//   * « Rattacher à… »: a simple search over clients, invoices and entries; once picked, the row turns into a
//     green line « … rattachée à AC-0057 · Rejoint « Traités » dans 8 s · Annuler » (Annuler unlinks);
//   * row icons Voir (the drawer) and Supprimer, without a confirmation window: the document goes to the
//     Corbeille for 15 days (20261214_document_trash.sql), the line says until when, Annuler restores it.
//     The Corbeille (owners and admins) lists it with Restaurer and the day it is erased for good.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import Page from '@/components/Page';
import Icon from '@/components/Icon';
import ConfirmRow from '@/components/ConfirmRow';
import IconBar, { type IconAction } from '@/components/IconBar';
import DataTable, { type Column, type RowGroup } from '@/components/DataTable';
import VaultDrop from '@/components/vault/VaultDrop';
import VaultDrawer from '@/components/vault/VaultDrawer';
import VaultCards from '@/components/vault/VaultCards';
import VaultToolbar from '@/components/vault/VaultToolbar';
import VaultInlineValue from '@/components/vault/VaultInlineValue';
import VaultLinkPicker from '@/components/vault/VaultLinkPicker';
import { useApp } from '@/context/AppContext';
import { useDeferred, type Deferred } from '@/lib/use-deferred';
import { refreshMenuBadges } from '@/lib/use-menu-badges';
import { usePermissions } from '@/lib/use-permissions';
import { useDocuments } from '@/lib/use-documents';
import { fetchJournalEntries } from '@/lib/api/accounting';
import type { JournalEntry } from '@/lib/accounting-data';
import { invoiceRef } from '@/lib/invoice-number';
import { fmt } from '@/data';
import {
  DOC_KIND_LABEL, clientVaultDocuments, docLinks, isUnlinked, linkLabel, parseFieldInput,
  type LinkKey, type LinkLabelContext, type VaultDocument,
} from '@/lib/vault';
import {
  docSubLine, doneSummary, doubtfulCell, filterChips, isToCheck, matchesFilter, matchesQuery, shortDate, todoSummary,
  vaultCards, vaultFigures, vaultRowOrder, vaultSearchText, vaultGroupOf, type VaultFilter,
} from '@/lib/vault-table';
import { linkTargets, type LinkTarget } from '@/lib/vault-link-search';
import { linkConfirm, purgeLine, restoreConfirm, trashConfirm, type TrashedDocument } from '@/lib/vault-trash';
import './VaultPage.css';

type Row = VaultDocument & { deletedAt?: string };

/** A green line in place of a row: what was done, the row as it was (it keeps its place), and « Annuler ». */
interface VaultLine {
  docId: string;
  text: string;
  sub: string;
  /** The row shown under the line, as it was before the action. */
  held: Row;
  undo: () => Promise<void>;
}

const amountText = (n?: number) => (n === undefined ? '' : `${fmt(n)}\u00a0F`);

export default function VaultPage() {
  const { writable, deletable } = usePermissions();
  const api = useDocuments({ trash: deletable });
  const { orgId, clients, clientsMap, invoices, quotes } = useApp();
  const [params, setParams] = useSearchParams();
  const clientFilter = params.get('client');
  const clearClient = () => setParams(p => { p.delete('client'); return p; }, { replace: true });
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState<VaultFilter>('all');
  const [query, setQuery] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const today = new Date().toISOString().slice(0, 10);

  // The green lines (one per row), with the row each one holds in place. Their countdowns are the
  // page's (use-deferred.ts): a line filtered out or folded away still goes on time, and its row
  // with it (else the held row would stay in the cards and counts until shown again).
  const queue = useDeferred<VaultLine>(() => {});
  const lines = queue.pending;
  const lineOf = (id: string) => queue.of(id);
  const addLine = (line: VaultLine) => queue.start(line.docId, line);
  // « Annuler » puts things back, then the line goes (the row is where it was); the menu's counts move
  const undoLine = (d: Deferred<VaultLine>) => async () => { await d.item.undo(); queue.cancel(d); refreshMenuBadges(); };

  // Accounting entries: read once, when « Rattacher à… » first opens or a document is linked to one
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const entriesAsked = useRef(false);
  const loadEntries = useCallback(() => {
    if (entriesAsked.current || !orgId) return;
    entriesAsked.current = true;
    setEntriesLoading(true);
    fetchJournalEntries(orgId, { includeDraft: true })
      .then(setEntries)
      .catch(err => { console.warn('[vault] entries not read', err); setEntries([]); })
      .finally(() => setEntriesLoading(false));
  }, [orgId]);
  const linksAnEntry = api.docs.some(d => d.links.journalEntryId);
  useEffect(() => { if (linksAnEntry) loadEntries(); }, [linksAnEntry, loadEntries]);

  // While a green line shows, its row stays as it was (in its group, in the counts); all move when it goes
  // A row is counted once: a document just trashed stays a live row (not yet in the Corbeille), one
  // just restored stays in the Corbeille (not yet live), until its line goes.
  const live = useMemo<Row[]>(() => {
    const held = lines.map(l => l.item.held);
    const byId = new Map(held.filter(h => !h.deletedAt).map(h => [h.id, h]));
    const inTrash = new Set(held.filter(h => h.deletedAt).map(h => h.id));
    const out: Row[] = api.docs.filter(d => !inTrash.has(d.id)).map(d => byId.get(d.id) ?? d);
    for (const [id, h] of byId) if (!api.docs.some(d => d.id === id)) out.push(h);
    return out;
  }, [api.docs, lines]);
  const trash = useMemo<Row[] | null>(() => {
    if (!api.trashed) return null;
    const held = lines.map(l => l.item.held);
    const stillLive = new Set(held.filter(h => !h.deletedAt).map(h => h.id));
    const out: Row[] = api.trashed.filter(d => !stillLive.has(d.id));
    for (const h of held) if (h.deletedAt && !out.some(d => d.id === h.id)) out.push(h);
    return out.sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''));
  }, [api.trashed, lines]);

  const forClient = useCallback(<T extends VaultDocument>(docs: T[]): T[] => {
    if (!clientFilter) return docs;
    const keep = new Set(clientVaultDocuments(
      docs, clientFilter,
      invoices.filter(i => i.client === clientFilter).map(i => i.id),
      quotes.filter(q => q.client === clientFilter).map(q => q.id),
    ).map(d => d.id));
    return docs.filter(d => keep.has(d.id));
  }, [clientFilter, invoices, quotes]);
  const scoped = useMemo(() => forClient(live), [forClient, live]);
  const scopedTrash = useMemo(() => (trash ? forClient(trash) : null), [forClient, trash]);

  const labels: LinkLabelContext = useMemo(() => ({
    clients: clientsMap,
    invoices: invoices.map(i => ({ id: i.id, number: i.number })),
    supplierBills: api.supplierBills.map(b => ({ id: b.id, piece: b.piece, supplier: b.supplier })),
  }), [clientsMap, invoices, api.supplierBills]);
  const entryLabel = useCallback((id: string) => {
    const e = entries?.find(x => x.id === id);
    return e ? [e.piece, e.label].filter(Boolean).join(' · ') : 'Écriture comptable';
  }, [entries]);
  const linksText = useCallback((d: VaultDocument) => docLinks(d)
    .map(l => (l.key === 'journalEntryId' ? entryLabel(l.id) : linkLabel(l.key, l.id, labels))).join(', '), [entryLabel, labels]);

  // What « Rattacher à… » searches, and what the drawer's « + Rattacher » offers
  const pickClients = useMemo(() => [...clients].sort((a, b) => a.name.localeCompare(b.name, 'fr')).map(c => ({ code: c.code, name: c.name })), [clients]);
  const issued = useMemo(() => invoices.filter(i => i.status !== 'draft'), [invoices]);
  const pickInvoices = useMemo(() => issued
    .map(i => ({ id: i.id, ref: invoiceRef(i), clientName: clientsMap[i.client]?.name ?? i.client })), [issued, clientsMap]);
  const targets = useMemo(() => linkTargets({
    clients: pickClients,
    invoices: issued.map(i => ({ id: i.id, ref: invoiceRef(i), clientName: clientsMap[i.client]?.name ?? i.client, amount: i.amount, issued: i.issued })),
    entries: entries?.map(e => ({ id: e.id, piece: e.piece, label: e.label, date: e.date, lines: e.lines })) ?? null,
  }), [pickClients, issued, clientsMap, entries]);

  const cards = useMemo(() => vaultCards(vaultFigures(scoped)), [scoped]);
  const chips = useMemo(() => filterChips(scoped, scopedTrash ? scopedTrash.length : null, today), [scoped, scopedTrash, today]);
  const inTrash = filter === 'trash' && !!scopedTrash;
  const rows = useMemo(() => {
    const base = inTrash ? scopedTrash! : vaultRowOrder(scoped.filter(d => matchesFilter(d, filter, today)), today);
    return query.trim() ? base.filter(d => matchesQuery(vaultSearchText(d, linksText(d)), query)) : base;
  }, [inTrash, scopedTrash, scoped, filter, query, today, linksText]);
  // The trash went away (no longer readable): back to every document
  useEffect(() => { if (filter === 'trash' && !scopedTrash) setFilter('all'); }, [filter, scopedTrash]);

  const groups = useMemo<RowGroup<Row>[] | undefined>(() => (inTrash ? undefined : [
    { key: 'todo', label: 'À traiter', match: d => vaultGroupOf(d, today) !== 'done', summary: rs => todoSummary(rs, today) },
    { key: 'done', label: 'Traités', match: d => vaultGroupOf(d, today) === 'done', summary: rs => doneSummary(rs) },
  ]), [inTrash, today]);

  // ---- actions -----------------------------------------------------------------------------------------------

  const docLabel = (d: VaultDocument) => d.title || d.fileName;

  const linkTo = async (doc: VaultDocument, target: LinkTarget): Promise<boolean> => {
    const ok = await api.link(doc, target.link, { silent: true });
    if (!ok) return false;
    refreshMenuBadges();
    const { text, sub } = linkConfirm(doc, target.short, isToCheck(doc, today));
    const key: LinkKey = target.link.key;
    addLine({
      docId: doc.id, text, sub, held: doc,
      undo: async () => {
        const now = api.docs.find(d => d.id === doc.id) ?? { ...doc, links: { ...doc.links, [key]: target.link.id } };
        if (!(await api.unlink(now, key))) throw new Error('Le rattachement n’a pas été retiré. Réessayez.');
      },
    });
    return true;
  };

  const trashDoc = async (doc: VaultDocument) => {
    if (openId === doc.id) setOpenId(null);
    const gone = await api.trash(doc);
    if (!gone) return;
    refreshMenuBadges();
    const { text, sub } = trashConfirm(doc, gone.deletedAt);
    addLine({
      docId: doc.id, text, sub, held: doc,
      undo: async () => { await api.restore(gone); },
    });
  };

  const restoreDoc = async (doc: TrashedDocument) => {
    const back = await api.restore(doc).catch(err => { console.error('[vault] restore', err); return null; });
    if (!back) return;
    refreshMenuBadges();
    const { text, sub } = restoreConfirm(doc);
    addLine({
      docId: doc.id, text, sub, held: doc,
      undo: async () => {
        if (!(await api.trash(back))) throw new Error('Le document n’a pas été remis dans la corbeille. Réessayez.');
      },
    });
  };

  const correct = (doc: VaultDocument, key: 'amount_ttc' | 'doc_date') => async (raw: string) => {
    const ok = await api.correct(doc, key, raw, { silent: true });
    if (ok) refreshMenuBadges();
    return ok;
  };
  const validate = (key: 'amount_ttc' | 'doc_date') => (raw: string) => {
    const parsed = parseFieldInput(key, raw, today);
    if ('error' in parsed) return parsed.error;
    return parsed.value === null ? (key === 'amount_ttc' ? 'Saisissez le montant TTC.' : 'Saisissez la date.') : null;
  };

  // ---- table -------------------------------------------------------------------------------------------------

  // The green line covers the whole row (VaultPage.css); the cells stay under it, hidden, so columns keep their widths
  const cover = (cell: (d: Row) => ReactNode) => (d: Row) => (lineOf(d.id)
    ? <span className="vault-covered" aria-hidden="true">{cell(d)}</span>
    : cell(d));

  const rowActions = (d: Row): IconAction[] => {
    if (d.deletedAt) {
      return deletable ? [{ icon: 'history', label: 'Restaurer', tone: 'brand', forward: true, onClick: () => { void restoreDoc(d as TrashedDocument); } }] : [];
    }
    const acts: IconAction[] = [{ icon: 'eye', label: 'Voir', onClick: () => setOpenId(d.id) }];
    if (deletable && d.source === 'vault') acts.push({ icon: 'trash', label: 'Supprimer', danger: true, onClick: () => { void trashDoc(d); } });
    return acts;
  };

  const columns: Column<Row>[] = [
    {
      key: 'doc', header: 'Document',
      cell: d => {
        const line = lineOf(d.id);
        if (line) {
          return (
            <>
              <span className="vault-line-space" aria-hidden="true" />
              <div className="vault-line">
                <ConfirmRow key={line.n} text={line.item.text} sub={line.item.sub} countdown={queue.countdownOf(line)}
                  onUndo={undoLine(line)} onExpire={() => {}} />
              </div>
            </>
          );
        }
        const sub = d.deletedAt ? purgeLine(d.deletedAt) : docSubLine(d, today);
        return (
          <span className="vault-two">
            <span className="vault-cell vault-name" title={docLabel(d)}>{docLabel(d)}</span>
            <span className="vault-cell dt-sub" title={sub}>{sub}</span>
          </span>
        );
      },
    },
    {
      key: 'kind', header: 'Type', width: '150px',
      cell: cover(d => (
        <span className={`vault-kind${d.source === 'kyb' ? ' kyb' : ` k-${d.kind}`}`}>{d.source === 'kyb' ? 'Dossier KYB' : DOC_KIND_LABEL[d.kind]}</span>
      )),
    },
    {
      key: 'date', header: 'Date', width: '120px',
      cell: cover(d => {
        if (!d.deletedAt && doubtfulCell(d, 'doc_date', today)) {
          return (
            <VaultInlineValue
              display={d.docDate ? shortDate(d.docDate, today) : '—'} initial={d.docDate ?? ''} input="date"
              label={`Date de ${docLabel(d)}`} editable={writable} validate={validate('doc_date')} onSave={correct(d, 'doc_date')}
            />
          );
        }
        return d.docDate ? <span className="vault-num">{shortDate(d.docDate, today)}</span> : <span className="dt-muted">—</span>;
      }),
    },
    {
      key: 'amount', header: 'Montant TTC', align: 'right', width: '160px',
      cell: cover(d => {
        if (!d.deletedAt && doubtfulCell(d, 'amount_ttc', today)) {
          return (
            <VaultInlineValue
              display={d.amountTtc === undefined ? '—' : amountText(d.amountTtc)} initial={d.amountTtc === undefined ? '' : String(d.amountTtc)}
              input="amount" label={`Montant TTC de ${docLabel(d)}`} editable={writable}
              validate={validate('amount_ttc')} onSave={correct(d, 'amount_ttc')}
            />
          );
        }
        return d.amountTtc === undefined ? <span className="dt-muted">—</span> : <span className="vault-num">{fmt(d.amountTtc)}</span>;
      }),
    },
    {
      key: 'links', header: 'Rattaché à', width: '220px',
      cell: cover(d => {
        if (!isUnlinked(d)) {
          const text = linksText(d);
          return <span className="vault-cell vault-linked" title={text}>{text}</span>;
        }
        if (writable && !d.deletedAt && d.source === 'vault') {
          return (
            <VaultLinkPicker
              docLabel={docLabel(d)} targets={targets} entriesLoading={entriesLoading}
              onOpen={loadEntries} onPick={t => linkTo(d, t)}
            />
          );
        }
        return <span className="vault-unlinked">Non rattaché</span>;
      }),
    },
    {
      key: 'actions', header: <span className="sr-only">Actions</span>, width: '76px',
      cell: cover(d => {
        const acts = rowActions(d);
        return acts.length ? <IconBar label={`Actions pour ${docLabel(d)}`} className="vault-ib" actions={acts} /> : null;
      }),
    },
  ];

  // The drawer's corrections and links move the menu's Coffre counts too
  const withRefresh = <A extends unknown[]>(f: (...a: A) => Promise<boolean>) => async (...a: A) => {
    const ok = await f(...a);
    if (ok) refreshMenuBadges();
    return ok;
  };
  const drawerApi = { ...api, correct: withRefresh(api.correct), link: withRefresh(api.link), unlink: withRefresh(api.unlink) };

  const open = openId ? api.docs.find(d => d.id === openId) ?? null : null;
  const close = useCallback(() => setOpenId(null), []);

  const empty = inTrash
    ? 'La corbeille est vide. Un document supprimé y reste 15 jours avant d’être effacé.'
    : query.trim() || filter !== 'all'
      ? 'Aucun document ne correspond.'
      : writable ? 'Aucun document : déposez vos premiers reçus et factures ci-dessus.' : 'Aucun document.';

  return (
    <Page
      section={{ label: 'Comptabilité', icon: 'notebook' }}
      title="Coffre"
      subtitle="Pièces justificatives"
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
      <VaultCards cards={cards} filter={filter} onFilter={setFilter} />

      {writable && <VaultDrop onFiles={files => {
        // Filtered on a client: link the file to that client (as from the client record), so it shows in the list.
        void api.uploadMany(files, clientFilter ? { link: { key: 'clientCode', id: clientFilter } } : undefined);
      }} queued={api.queued} inputRef={fileInput} />}

      {clientFilter && (
        <div className="vault-client-filter" role="status">
          <Icon name="user" size={14} ariaHidden />
          <span>Documents de <b>{clientsMap[clientFilter]?.name ?? clientFilter}</b></span>
          <button type="button" className="btn btn-sm" onClick={clearClient}>
            <Icon name="x" size={13} ariaHidden />Voir tous les documents
          </button>
        </div>
      )}

      <div className="vault-table">
        <VaultToolbar chips={chips} filter={filter} onFilter={setFilter} query={query} onQuery={setQuery} />
        <DataTable<Row>
          key={inTrash ? 'trash' : 'live'}
          caption={inTrash ? 'Corbeille du Coffre' : 'Coffre'}
          rows={rows}
          rowKey={d => d.id}
          rowLabel={docLabel}
          noun={{ one: 'document', many: 'documents' }}
          columns={columns}
          groups={groups}
          onRowClick={inTrash ? undefined : d => { if (!lineOf(d.id)) setOpenId(d.id); }}
          emptyMessage={empty}
        />
      </div>

      {open && (
        <VaultDrawer
          key={open.id}
          doc={open}
          api={drawerApi}
          writable={writable}
          deletable={deletable}
          labels={labels}
          clients={pickClients}
          invoices={pickInvoices}
          onDelete={() => { void trashDoc(open); }}
          onClose={close}
        />
      )}
    </Page>
  );
}
