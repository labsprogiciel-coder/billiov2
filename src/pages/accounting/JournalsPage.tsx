// Journaux (PRO-180), lot 4 (board « Comptabilité », Proposé): the three figures
// with their grey line (Brouillons, Mouvement total with its change, Contrôle),
// then the entries grouped « À comptabiliser » (unbalanced drafts first, then the
// oldest) before « Comptabilisées » (latest first). A draft row has a real
// « Comptabiliser » button, or « Écart … · Corriger » when it doesn't balance, and
// « ⋯ » for the rest (Modifier, Voir les lignes, Supprimer). Posting is final
// (there is no « décomptabiliser »): the row turns into a green line with
// « Annuler » and the post is only sent once its 8 s are over. Deleting a draft
// works the same way, without the browser's confirmation box.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePermissions } from '@/lib/use-permissions';
import Icon from '@/components/Icon';
import { PageSkeleton } from '@/components/SkeletonLoader';
import DrawerPanel from '@/components/accounting/DrawerPanel';
import JournalBadge from '@/components/accounting/JournalBadge';
import StatusPill from '@/components/accounting/StatusPill';
import DataTable, { SummaryStrip, type Column, type RowGroup, type StatusFilter } from '@/components/DataTable';
import IconBar, { type IconAction } from '@/components/IconBar';
import ConfirmRow from '@/components/ConfirmRow';
import type { JournalEntry, Journal, Account } from '@/lib/accounting-data';
import { fmt, acctOf } from '@/lib/accounting-data';
import { entrySource } from '@/lib/ledger';
import EntryComposer, { type ComposerPayload } from '@/components/accounting/EntryComposer';
import { useBalanceFns, useJournalsData } from '@/lib/accounting-hooks';
import { csvBlob } from '@/lib/csv';
import { downloadBlob } from '@/lib/download';
import { todayISO } from '@/lib/invoice-status';
import { exerciseYear } from '@/lib/period';
import { UNDO_DELAY_MS } from '@/lib/use-undoable';
import { useDeferred, type Deferred } from '@/lib/use-deferred';
import { refreshMenuBadges } from '@/lib/use-menu-badges';
import {
  ddmm, draftsSummary, entryCredit, entryDebit, entryOrigin, entryRef, gapLabel, isBalanced, journalConfirm,
  journalFigures, journalGroup, journalOrder, journalStripItems,
} from '@/lib/journal-table';
import Page from '@/components/Page';
import './JournalsPage.css';

const SECONDS = Math.round(UNDO_DELAY_MS / 1000);
const NBSP = '\u00a0';
// The page's place in the app (label first: not a row action for the icon-family check)
const SECTION = { label: 'Comptabilité', icon: 'notebook' };

function entryStatus(e: JournalEntry): string {
  if (!isBalanced(e)) return 'unbalanced';
  return e.posted ? 'posted' : 'draft';
}

function EntryDrawer({
  entry, journals, accounts, onClose, onPost, onDelete, onFix,
}: {
  entry: JournalEntry; journals: Record<string, Journal>; accounts: Account[]; onClose: () => void;
  /** Starts the deferred post or delete (green line in the table). */
  onPost: (e: JournalEntry) => void; onDelete: (e: JournalEntry) => void;
  /** Opens the composer on this draft; absent when the role can't. */
  onFix?: (e: JournalEntry) => void;
}) {
  const j = journals[entry.journal];
  const total = entryDebit(entry);
  const balanced = isBalanced(entry);
  const { postable } = usePermissions();
  return (
    <DrawerPanel open onClose={onClose} title={entry.label} subtitle={`${entry.piece} · ${entry.date} · origine : ${entrySource(entry)}`}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 18 }}>
        {j && <JournalBadge journal={j} />}
        <StatusPill status={entryStatus(entry)} />
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--color-text-tertiary)', marginLeft: 'auto' }}>{entry.piece}</span>
      </div>

      <div style={{ border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', overflow: 'hidden', marginBottom: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr 110px 110px', gap: 8, padding: '8px 14px', background: 'var(--color-background-secondary)', fontSize: 'var(--fs-2xs)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--color-text-secondary)' }}>
          <span>Compte</span><span>Libellé</span><span style={{ textAlign: 'right' }}>Débit</span><span style={{ textAlign: 'right' }}>Crédit</span>
        </div>
        {entry.lines.map((l, i) => {
          const a = accounts.find(x => x.num === l.acct) ?? acctOf(l.acct);
          return (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '80px 1fr 110px 110px', gap: 8, padding: '10px 14px', borderTop: '0.5px solid var(--color-border-tertiary)', fontSize: 'var(--fs-sm)', alignItems: 'center' }}>
              <span className="mono" style={{ fontWeight: 700, color: 'var(--brand)' }}>{l.acct}</span>
              <span style={{ color: 'var(--color-text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a?.label ?? '—'}</span>
              <span className="mono" style={{ textAlign: 'right', fontWeight: l.d > 0 ? 600 : 400, color: l.d > 0 ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)' }}>{l.d > 0 ? fmt(l.d) : '—'}</span>
              <span className="mono" style={{ textAlign: 'right', fontWeight: l.c > 0 ? 600 : 400, color: l.c > 0 ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)' }}>{l.c > 0 ? fmt(l.c) : '—'}</span>
            </div>
          );
        })}
      </div>

      <div className={`balance-banner ${balanced ? 'ok' : 'err'}`}>
        <Icon name={balanced ? 'circle-check' : 'alert-triangle'} size={16} />
        {balanced ? `Écriture équilibrée · ${fmt(total)} F CFA` : `Écriture déséquilibrée · ${gapLabel(entry)}`}
      </div>

      {entry.posted
        ? <p style={{ fontSize: 'var(--fs-sm)', color: 'var(--color-text-secondary)', marginTop: 14, display: 'flex', gap: 6, alignItems: 'center' }}><Icon name="lock" size={14} />Écriture comptabilisée : elle ne se modifie plus. Pour la corriger, saisissez une autre écriture.</p>
        : postable && (
          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <button type="button" className="btn btn-danger" style={{ flex: 1, justifyContent: 'center' }} onClick={() => onDelete(entry)}>
              <Icon name="trash" />Supprimer le brouillon
            </button>
            {balanced
              ? (
                <button type="button" className="btn btn-primary" style={{ flex: 2, justifyContent: 'center' }} onClick={() => onPost(entry)}>
                  <Icon name="check" />Comptabiliser
                </button>
              )
              : onFix && (
                <button type="button" className="btn btn-primary" style={{ flex: 2, justifyContent: 'center' }} onClick={() => onFix(entry)}>
                  <Icon name="edit" />Corriger
                </button>
              )}
          </div>
        )}
    </DrawerPanel>
  );
}

interface Pending { kind: 'post' | 'delete'; entry: JournalEntry }

export default function JournalsPage() {
  const { writable, postable } = usePermissions();
  const { data, loading, postEntry, removeEntry, createEntry, moveDocuments } = useJournalsData(true);
  const [selected, setSelected] = useState<JournalEntry | null>(null);
  const [composer, setComposer] = useState<{ from?: JournalEntry } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const shownRef = useRef<JournalEntry[]>([]);
  const today = todayISO();
  // Correcting replaces the draft: it takes deleting it, so the roles that post (as « Supprimer »)
  const canFix = writable && postable;

  const entries = useMemo(() => journalOrder(data?.entries ?? []), [data]);
  const journals = useMemo(() => data?.journals ?? {}, [data]);
  const accounts = useMemo(() => data?.accounts ?? [], [data]);
  const { signedOf } = useBalanceFns(data ? { entries, opening: data.opening, year: data.year } : null);
  const strip = useMemo(() => journalStripItems(journalFigures(entries, today)), [entries, today]);

  // ── Deferred post / delete: sent when the green line's time is up, dropped on « Annuler ».
  // The page keeps the countdowns (use-deferred.ts): a line filtered out of the table, or on
  // another page of it, still sends its action on time. Leaving the page sends what is left.
  const actions = useRef({ postEntry, removeEntry });
  useEffect(() => { actions.current = { postEntry, removeEntry }; });
  const send = useCallback(async (p: Pending) => {
    try {
      if (p.kind === 'post') await actions.current.postEntry(p.entry.id);
      else await actions.current.removeEntry(p.entry.id);
    } catch {
      setFailure(p.kind === 'post'
        ? `${entryRef(p.entry)} n’a pas pu être comptabilisée : votre rôle ne le permet pas, ou la connexion a échoué. Elle reste dans «${NBSP}À comptabiliser${NBSP}».`
        : `Le brouillon ${entryRef(p.entry)} n’a pas pu être supprimé : votre rôle ne le permet pas, ou la connexion a échoué.`);
    } finally {
      refreshMenuBadges();
    }
  }, []);
  const queue = useDeferred<Pending>(p => { void send(p); });
  const start = (kind: Pending['kind'], entry: JournalEntry) => {
    setSelected(null);
    setFailure(null);
    queue.start(entry.id, { kind, entry });
  };
  const pendingOf = queue.of;

  // « Corriger » / « Modifier »: the composer starts from the draft; saving makes the new draft, moves the
  // Coffre's documents linked to the old one onto it, then drops the old one. If the documents can't be
  // moved, the old draft stays (deleting it would unlink them without a word).
  const createFrom = (from?: JournalEntry) => async (p: ComposerPayload): Promise<string> => {
    const id = await createEntry(p);
    if (from) setFailure(await replaceDraft(from, id));
    refreshMenuBadges();
    return id;
  };
  const replaceDraft = async (from: JournalEntry, id: string): Promise<string | null> => {
    try { await moveDocuments(from.id, id); } catch {
      return `Le brouillon corrigé est enregistré, mais les documents du Coffre rattachés à ${entryRef(from)} n’ont pas pu le suivre : l’ancien brouillon est gardé dans «${NBSP}À comptabiliser${NBSP}». Rattachez-les au nouveau, puis supprimez-le.`;
    }
    try { await removeEntry(from.id); } catch {
      return `Le brouillon corrigé est enregistré, mais l’ancien ${entryRef(from)} n’a pas pu être retiré : supprimez-le dans «${NBSP}À comptabiliser${NBSP}».`;
    }
    return null;
  };
  const fix = (e: JournalEntry) => { setSelected(null); if (canFix) setComposer({ from: e }); else setSelected(e); };

  const filters = useMemo<StatusFilter<JournalEntry>[]>(() => {
    const used = new Set(entries.map(e => e.journal));
    return Object.values(journals).filter(j => used.has(j.code)).map(j => ({ key: j.code, label: j.name, match: (e: JournalEntry) => e.journal === j.code }));
  }, [entries, journals]);
  const groups = useMemo<RowGroup<JournalEntry>[]>(() => [
    { key: 'todo', label: 'À comptabiliser', match: e => journalGroup(e) === 'todo', summary: rows => draftsSummary(rows, today) },
    { key: 'posted', label: 'Comptabilisées', match: e => journalGroup(e) === 'posted', summary: () => 'par date' },
  ], [today]);
  const search = useMemo(() => ({
    placeholder: 'Pièce, libellé, compte…',
    text: (e: JournalEntry) => `${e.piece} ${e.label} ${e.lines.map(l => l.acct).join(' ')}`,
  }), []);
  const onShown = useCallback((rows: JournalEntry[]) => { shownRef.current = rows; }, []);

  const labelOf = (num: string) => accounts.find(a => a.num === num)?.label ?? acctOf(num)?.label ?? '—';
  function exportCsv() {
    const rows = shownRef.current.flatMap(e => e.lines.map(l => [e.date, e.journal, e.piece, e.label, entrySource(e), l.acct, labelOf(l.acct), l.d || '', l.c || '', e.posted ? 'Comptabilisée' : 'Brouillon']));
    downloadBlob(csvBlob(['Date', 'Journal', 'Pièce', 'Libellé', 'Origine', 'Compte', 'Intitulé', 'Débit', 'Crédit', 'Statut'], rows), `journaux-${todayISO()}.csv`);
  }

  if (loading) return <PageSkeleton section={SECTION} title="Journaux" variant="accounting" rows={6} />;

  // The green line covers its row (see JournalsPage.css): the cells stay under it, hidden, so the columns keep their widths
  const confirmCell = (d: Deferred<Pending>) => {
    const c = journalConfirm(d.item.kind, d.item.entry, SECONDS);
    return (
      <>
        <span className="jrn-confirm-space" aria-hidden="true" />
        <div className="jrn-confirm">
          <ConfirmRow key={d.n} text={c.text} sub={c.sub} countdown={queue.countdownOf(d)}
            onUndo={() => queue.cancel(d)} onExpire={() => {}} />
        </div>
      </>
    );
  };
  const cover = (cell: (e: JournalEntry) => ReactNode) => (e: JournalEntry) => (pendingOf(e.id)
    ? <span className="jrn-covered" aria-hidden="true">{cell(e)}</span>
    : cell(e));

  const nextStep = (e: JournalEntry) => {
    if (e.posted) return <span className="jrn-done">Comptabilisée</span>;
    const ref = entryRef(e);
    const more: IconAction[] = [];
    if (canFix) more.push({ key: 'edit', icon: 'edit', label: 'Modifier', onClick: () => fix(e) });
    more.push({ key: 'see', icon: 'eye', label: 'Voir les lignes', onClick: () => setSelected(e) });
    if (postable) more.push({ key: 'del', icon: 'trash', label: 'Supprimer', danger: true, onClick: () => start('delete', e) });
    let main: ReactNode = null;
    if (!isBalanced(e)) {
      main = (
        <button type="button" className="btn btn-sm jrn-gap" onClick={() => fix(e)} aria-label={`${gapLabel(e)} sur ${ref} : corriger`}>
          {gapLabel(e)} · Corriger
        </button>
      );
    } else if (postable) {
      main = (
        <button type="button" className="btn btn-sm btn-primary" onClick={() => start('post', e)} aria-label={`Comptabiliser ${ref}`}>
          Comptabiliser
        </button>
      );
    }
    // « ⋯ » holds the rest, Supprimer last in red
    return <span className="jrn-next">{main}<IconBar label={`Actions pour ${ref}`} actions={more} max={1} /></span>;
  };

  const columns: Column<JournalEntry>[] = [
    { key: 'date', header: 'Date', width: '72px', cell: e => { const p = pendingOf(e.id); return p ? confirmCell(p) : <span className="jrn-nowrap">{ddmm(e.date)}</span>; } },
    { key: 'journal', header: 'Journal', width: '72px', cell: cover(e => (journals[e.journal] ? <JournalBadge journal={journals[e.journal]} /> : e.journal)) },
    {
      key: 'label', header: 'Libellé',
      cell: cover(e => (
        <span className="jrn-two">
          <span className="jrn-cell"><b>{entryRef(e)}</b>{e.piece.trim() && e.label ? <> · {e.label}</> : null}</span>
          <span className="jrn-cell jrn-sub">{entryOrigin(e)}</span>
        </span>
      )),
    },
    { key: 'debit', header: 'Débit', align: 'right', width: '120px', cell: cover(e => <span className="jrn-num">{fmt(entryDebit(e))}</span>) },
    { key: 'credit', header: 'Crédit', align: 'right', width: '120px', cell: cover(e => <span className="jrn-num">{fmt(entryCredit(e))}</span>) },
    { key: 'next', header: <span className="sr-only">Suite</span>, width: '230px', cell: cover(nextStep) },
  ];

  return (
    <Page
      section={SECTION}
      title="Journaux"
      subtitle="Chaque écriture avec ses lignes. Une écriture comptabilisée ne se modifie plus."
      actions={<>
        <span className="period-pill"><span className="dot" />Exercice {exerciseYear()} · ouvert</span>
        <button type="button" className="btn" onClick={exportCsv} disabled={entries.length === 0}><Icon name="download" />Exporter (CSV)</button>
        {writable && <button type="button" className="btn btn-primary" onClick={() => setComposer({})}><Icon name="plus" />Nouvelle écriture</button>}
      </>}
      mainStyle={{ position: 'relative' }}
      after={<>
        {selected && (
          <EntryDrawer entry={selected} journals={journals} accounts={accounts} onClose={() => setSelected(null)}
            onPost={e => start('post', e)} onDelete={e => start('delete', e)} onFix={canFix ? fix : undefined} />
        )}
        {composer && data && (
          <EntryComposer journals={journals} accounts={accounts} entries={entries} periods={data.periods} signedOf={signedOf}
            postable={postable} onClose={() => setComposer(null)} onCreate={createFrom(composer.from)} onPost={postEntry}
            initial={composer.from} />
        )}
      </>}
    >
      <SummaryStrip items={strip} />

      {failure && (
        <div className="jrn-failure" role="alert">
          <Icon name="alert-triangle" size={15} ariaHidden />
          <span>{failure}</span>
          <button type="button" className="confirm-undo" onClick={() => setFailure(null)}>Fermer</button>
        </div>
      )}

      <DataTable
        caption="Écritures des journaux"
        rows={entries}
        rowKey={e => e.id}
        rowLabel={e => `l’écriture ${entryRef(e)}`}
        noun={{ one: 'écriture', many: 'écritures' }}
        allLabel="Tous"
        columns={columns}
        filters={filters}
        groups={groups}
        search={search}
        pageSize={50}
        onShownChange={onShown}
        onRowClick={e => { if (!pendingOf(e.id)) setSelected(e); }}
        footerSummary={shown => {
          const d = shown.reduce((s, e) => s + entryDebit(e), 0);
          const c = shown.reduce((s, e) => s + entryCredit(e), 0);
          return <>Débit <b>{fmt(d)}</b> · crédit <b>{fmt(c)}</b> · {Math.round(d) === Math.round(c) ? <b className="jrn-ok">équilibré</b> : <b className="jrn-ko">déséquilibré</b>}</>;
        }}
        emptyMessage={entries.length === 0 ? 'Aucune écriture pour le moment. Les factures et paiements en créent, ou saisissez-en une.' : 'Aucune écriture ne correspond au journal ou à la recherche.'}
      />
    </Page>
  );
}
