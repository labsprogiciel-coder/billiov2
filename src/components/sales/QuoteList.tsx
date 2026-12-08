// Devis in the ERP look (PRO-165): summary strip and the shared dense table.
// QuotesPage renders this; converting, duplicating and deleting stay in the page.
//
// Lot 3, « la réponse du client en un clic » : each figure of the strip has its
// grey line (and a change for « Devisé sur 90 jours »); rows are grouped by
// urgency (à facturer, sans réponse — expiring soonest first —, brouillons, then
// « Terminés » folded). Hovering or focusing a row shows its icon buttons in
// « Suite »: Marquer accepté / refusé, Relancer, Facturer, PDF on a sent quote. An answer turns the
// row into a green line with « Annuler » for 8 s, then the row moves to its new
// group. An accepted quote shows « Facturer » (the existing conversion).

import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { invoiceRef } from '@/lib/invoice-number';
import DataTable, { SummaryStrip, type Column, type RowGroup, type StatusFilter } from '@/components/DataTable';
import IconBar, { type IconAction } from '@/components/IconBar';
import { useApp } from '@/context/AppContext';
import { OwnerFilter, ReassignControl } from '@/components/owner/OwnerControls';
import { usePermissions } from '@/lib/use-permissions';
import { useTeam } from '@/lib/use-team';
import { useReassign } from '@/lib/use-reassign';
import { useQuoteAnswer, type QuoteAnswer } from '@/lib/use-quote-answer';
import { useQuoteReminder } from '@/lib/use-quote-reminder';
import { useQuotePdf } from '@/lib/use-quote-pdf';
import { UNDO_DELAY_MS } from '@/lib/use-undoable';
import { todayISO } from '@/lib/invoice-status';
import {
  ownerKey, ownerOptions, quoteAnswerSub, quoteGroupSummary, quoteLapsed, quoteListFigures, quoteOrder, quoteRowStatus,
  quoteStripItems, quoteUrgency, quoteValidHint, type QuoteUrgency,
} from '@/lib/sales-tables';
import { fmt, fmtDate } from '@/data';
import type { Quote } from '@/lib/schemas';
import './QuoteList.css';

// Chips in the order of the groups
const filtersFor = (today: string): StatusFilter<Quote>[] => [
  { key: 'invoice', label: 'À facturer',   match: q => quoteUrgency(q, today) === 'invoice' },
  { key: 'waiting', label: 'Sans réponse', match: q => quoteUrgency(q, today) === 'waiting' },
  { key: 'draft',   label: 'Brouillons',   match: q => quoteUrgency(q, today) === 'draft' },
  { key: 'done',    label: 'Terminés',     match: q => quoteUrgency(q, today) === 'done' },
];
const GROUPS: { key: QuoteUrgency; label: string; collapsed?: boolean; foldedNote?: string }[] = [
  { key: 'invoice', label: 'À facturer' },
  { key: 'waiting', label: 'Sans réponse' },
  { key: 'draft',   label: 'Brouillons' },
  { key: 'done',    label: 'Terminés', collapsed: true, foldedNote: 'repliés' },
];
const answerSub = (s: QuoteAnswer) => quoteAnswerSub(s, Math.round(UNDO_DELAY_MS / 1000));

export interface QuoteListProps {
  writable: boolean;
  deletable: boolean;
  onOpen: (id: string) => void;
  /** « Modifier » on a draft: opens it in the editor (PRO-185); onOpen when omitted */
  onEdit?: (id: string) => void;
  onConvert: (quote: Quote) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** A duplicate is being made: others wait. */
  duplicating: boolean;
  /** A green line the page puts on one row (e.g. « DEV-0124 créé à partir de DEV-0113 » after « Dupliquer »). */
  notice?: { quoteId: string; node: ReactNode } | null;
}

export default function QuoteList({ writable, deletable, onOpen, onEdit, onConvert, onDuplicate, onDelete, duplicating, notice }: QuoteListProps) {
  const { quotes, invoices, clientsMap, userId, userRole } = useApp();
  const navigate = useNavigate();
  const today = todayISO();
  const invoiceById = useMemo(() => new Map(invoices.map(i => [i.id, i])), [invoices]);
  const clientName = (id: string) => clientsMap[id]?.name ?? id;

  // While an answer's green line shows, its row keeps the place it had (`held`), then moves
  const [held, setHeld] = useState<Map<string, Quote>>(() => new Map());
  const release = (id: string) => setHeld(prev => {
    if (!prev.has(id)) return prev;
    const next = new Map(prev); next.delete(id); return next;
  });
  const answer = useQuoteAnswer({ sub: answerSub, onExpire: c => release(c.quoteId), onUndone: c => release(c.quoteId) });
  const pdf = useQuotePdf();
  const remind = useQuoteReminder({ onDownloadPdf: id => void pdf.download(id) });
  const reply = (q: Quote, status: QuoteAnswer) => {
    setHeld(prev => new Map(prev).set(q.id, q));
    void answer.answer(q, status).then(ok => { if (!ok) release(q.id); });
  };
  const confirming = (q: Quote) => !!(answer.confirmation(q.id) || remind.confirmation(q.id) || notice?.quoteId === q.id);

  // Figures, chips, groups and footer all count what the table shows (a held row included)
  const { confirmations } = answer;
  const rows = useMemo(() => {
    const answering = new Set(confirmations.map(c => c.quoteId));
    const shown = held.size ? quotes.map(q => (answering.has(q.id) || answer.busy === q.id ? held.get(q.id) ?? q : q)) : quotes;
    return quoteOrder(shown, today);
  }, [quotes, held, confirmations, answer.busy, today]);
  const strip = useMemo(() => quoteStripItems(quoteListFigures(rows, today)), [rows, today]);
  const filters = useMemo(() => filtersFor(today), [today]);
  const groups = useMemo<RowGroup<Quote>[]>(() => GROUPS.map(g => ({
    ...g, match: q => quoteUrgency(q, today) === g.key, summary: rs => quoteGroupSummary(g.key, rs),
  })), [today]);

  // « Responsable » (PRO-172): members start on their own records
  const { managesOrg } = usePermissions();
  const team = useTeam(managesOrg);
  const { reassign, busy: reassigning } = useReassign();
  const [ownerFilter, setOwnerFilter] = useState('all');
  const ownerChoices = useMemo(() => ownerOptions(rows), [rows]);
  const ownedRows = useMemo(
    () => ownerFilter === 'all' ? rows : rows.filter(r => ownerKey(r) === ownerFilter),
    [rows, ownerFilter],
  );
  // Members only see their own records (the database filters them): no « Toute l'équipe » switch or Responsable filter
  const onlyOwn = userRole === 'member';
  const mine = useMemo(() => ({
    label: 'Mes devis', isMine: (r: { ownerId?: string }) => r.ownerId === userId, defaultOn: userRole === 'member',
  }), [userId, userRole]);
  const search = useMemo(() => ({
    placeholder: 'N°, client ou objet…',
    text: (q: Quote) => `${q.id} ${clientsMap[q.client]?.name ?? q.client} ${q.subject}`,
  }), [clientsMap]);

  const openRow = (q: Quote) => { if (!confirming(q)) onOpen(q.id); };

  // The green line covers the row (see QuoteList.css): its cells stay under it, hidden, so the
  // columns keep their widths
  const confirmCell = (q: Quote) => (
    <>
      <span className="quo-confirm-space" aria-hidden="true" />
      <div className="quo-confirm">{answer.renderConfirm(q.id) ?? remind.renderConfirm(q.id) ?? (notice?.quoteId === q.id ? notice.node : null)}</div>
    </>
  );
  const cover = (cell: (q: Quote) => ReactNode) => (q: Quote) => (confirming(q)
    ? <span className="quo-covered" aria-hidden="true">{cell(q)}</span>
    : cell(q));

  // At most 3 buttons per row (board « Icônes d’action »): a sent quote keeps Accepté and
  // Refusé, the rest (Relancer, Facturer, PDF, Supprimer) goes into « ⋯ »
  const rowBar = (q: Quote) => {
    const answering = answer.busy !== null;
    const answerHint = answer.busy === q.id ? 'Enregistrement…' : 'Patientez';
    const actions: IconAction[] = [];
    if (writable && q.status === 'sent') {
      actions.push(
        { key: 'acc', icon: 'check', label: 'Marquer accepté', forward: true, onClick: () => reply(q, 'accepted'), disabled: answering, hint: answerHint },
        { key: 'dec', icon: 'x', label: 'Marquer refusé', forward: true, onClick: () => reply(q, 'declined'), disabled: answering, hint: answerHint },
      );
      if (!quoteLapsed(q, today)) actions.push({ key: 'rem', icon: 'bell', label: 'Relancer', onClick: () => remind.open(q.id) });
      // The client said yes by phone: invoice it straight away, as the quote page allows
      actions.push({ key: 'inv', icon: 'arrow-right', label: 'Facturer', onClick: () => onConvert(q) });
    }
    if (writable && q.status === 'draft') {
      actions.push({ key: 'edit', icon: 'edit', label: 'Modifier', forward: true, onClick: () => (onEdit ?? onOpen)(q.id) });
    }
    if (writable && quoteUrgency(q, today) === 'done' && q.status !== 'sent') {
      actions.push({ key: 'dup', icon: 'copy', label: 'Dupliquer', onClick: () => onDuplicate(q.id), disabled: duplicating, hint: 'Copie en cours…' });
    }
    actions.push({
      key: 'pdf', icon: 'download', label: 'PDF', menuLabel: 'Télécharger le PDF', onClick: () => void pdf.download(q.id),
      disabled: pdf.downloading !== null || !pdf.ready, hint: pdf.downloading ? 'PDF en cours…' : 'Patientez',
    });
    if (deletable) actions.push({ key: 'del', icon: 'trash', label: 'Supprimer', danger: true, onClick: () => onDelete(q.id) });
    return <IconBar label={`Actions pour ${q.id}`} className="quo-ib" actions={actions} />;
  };

  const nextStep = (q: Quote) => {
    if (writable && q.status === 'accepted') {
      return (
        <button type="button" className="btn btn-sm btn-primary" onClick={e => { e.stopPropagation(); onConvert(q); }} aria-label={`Facturer le devis ${q.id}`}>
          Facturer
        </button>
      );
    }
    // A converted quote links to the invoice it became
    const inv = q.invoiceId ? invoiceById.get(q.invoiceId) : undefined;
    if (inv) return <button type="button" className="dt-linkcell" onClick={e => { e.stopPropagation(); navigate(`/invoices/${inv.id}`); }} aria-label={`Ouvrir la facture ${invoiceRef(inv)} issue de ce devis`}>→ {invoiceRef(inv)}</button>;
    // The groups say where a quote stands; in « Terminés » the outcome (refusé, expiré…) still needs a word
    if (quoteUrgency(q, today) === 'done') return <span className="dt-muted quo-nowrap">{quoteRowStatus(q, today).label}</span>;
    return null;
  };

  const columns: Column<Quote>[] = [
    {
      key: 'number', header: 'N°', width: '120px',
      cell: q => (confirming(q) ? confirmCell(q) : <b className="dt-ref quo-nowrap">{q.id}</b>),
    },
    { key: 'client', header: 'Client', cell: cover(q => <span className="dt-clip quo-client" title={clientName(q.client)}>{clientName(q.client)}</span>) },
    { key: 'subject', header: 'Objet', cell: cover(q => <span className="dt-clip" title={q.subject}>{q.subject}</span>) },
    { key: 'owner', header: 'Responsable', hidden: onlyOwn, cell: cover(q => q.ownerName ? <span className="quo-nowrap">{q.ownerName}</span> : <span className="dt-muted">—</span>) },
    {
      key: 'valid', header: 'Valide jusqu’au', width: '140px',
      cell: cover(q => {
        if (q.status === 'draft') return <span className="dt-muted">—</span>;
        const hint = quoteValidHint(q, today);
        if (!hint) return <span className="quo-nowrap">{fmtDate(q.valid)}</span>;
        const urgent = hint.urgent && hint.text !== 'expiré';
        return (
          <span className="quo-two">
            <span className={urgent ? 'dt-late quo-strong' : undefined}>{fmtDate(q.valid)}</span>
            <span className={`dt-sub${hint.urgent ? ' dt-late' : ''}`}>{hint.text}</span>
          </span>
        );
      }),
    },
    { key: 'amount', header: 'Montant TTC', align: 'right', cell: cover(q => <span className="quo-nowrap">{fmt(q.amount)}</span>) },
    {
      key: 'next', header: 'Suite', width: '230px',
      cell: cover(q => <span className="quo-next">{nextStep(q)}{rowBar(q)}</span>),
    },
  ];

  return (
    <>
      <SummaryStrip items={strip} />
      <DataTable
        caption="Devis"
        rows={ownedRows}
        rowKey={q => q.id}
        rowLabel={q => `le devis ${q.id}`}
        noun={{ one: 'devis', many: 'devis' }}
        allLabel="Tous"
        columns={columns}
        filters={filters}
        groups={groups}
        search={search}
        onRowClick={openRow}
        mine={onlyOwn ? undefined : mine}
        toolbarExtra={onlyOwn ? undefined : <OwnerFilter options={ownerChoices} value={ownerFilter} onChange={setOwnerFilter} />}
        selectable={managesOrg}
        bulkActions={(selected, clear) => (
          <ReassignControl
            team={team}
            busy={reassigning}
            onAssign={id => {
              const name = team.find(m => m.id === id)?.name ?? '';
              void reassign('quotes', selected.map(q => q.id), id, name).then(ok => { if (ok) clear(); });
            }}
          />
        )}
        footerSummary={shown => <>Total <b>{fmt(shown.reduce((s, q) => s + q.amount, 0))}&nbsp;F&nbsp;CFA</b></>}
        emptyMessage={quotes.length === 0 ? 'Aucun devis pour le moment. Créez un devis pour commencer.' : 'Aucun devis ne correspond.'}
      />
      {remind.dialog}
    </>
  );
}
