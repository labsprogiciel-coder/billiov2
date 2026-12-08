// Factures in the ERP look (PRO-165): summary strip and the shared dense table.
// InvoicesPage renders this and makes the PDF. Credit notes are listed with the
// invoices (PRO-168), each just above the invoice it credits.
//
// Lot 2, « l'urgent en haut » : the strip is this month against the same date
// last month; rows are grouped by urgency (late, due within 7 days, waiting,
// drafts, then « Réglé » folded). Hovering or focusing a row shows its icon
// buttons (Encaisser, Relancer, PDF) in the status cell. Encaisser opens the
// shared payment dialog; once saved, the row turns into a green line with
// « Annuler » for 8 s, then moves to its new group. Relancer opens the send
// dialog over the list. A draft just deleted (on its page or in the editor) shows as a
// green line in « Brouillons » for 8 s; « Annuler » takes it back from the trash.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import DataTable, { SummaryStrip, type Column, type RowGroup, type StatusFilter } from '@/components/DataTable';
import IconBar, { IconButton } from '@/components/IconBar';
import ConfirmRow from '@/components/ConfirmRow';
import { usePaymentFlow } from '@/lib/use-payment-flow';
import { useDeferred } from '@/lib/use-deferred';
import { restoreInvoiceDraft } from '@/lib/api/invoices';
import { restoreRefusal, trashedLine } from '@/lib/invoice-trash';
import type { Invoice } from '@/lib/schemas';
import { useReminderFlow } from '@/lib/use-reminder-flow';
import { invoiceWithholding, paymentDialogInvoice } from '@/lib/payment-flow';
import { fetchLineItems } from '@/lib/api/line-items';
import { todayISO } from '@/lib/invoice-status';
import './InvoiceList.css';
import { useApp } from '@/context/AppContext';
import { OwnerFilter, ReassignControl } from '@/components/owner/OwnerControls';
import { usePermissions } from '@/lib/use-permissions';
import { useTeam } from '@/lib/use-team';
import { useReassign } from '@/lib/use-reassign';

import { useNavigate } from 'react-router-dom';
import { useCreditNoteDrafts, useCreditNotes } from '@/lib/use-credit-notes';
import { creditNoteRef, invoiceRef } from '@/lib/invoice-number';
import { CREDIT_NATURES } from '@/lib/credit-note';
import {
  bookingStatus, docRows, docUrgency, dueHint, invoiceListStatus, invoiceMonthFigures, invoiceRows, invoiceStripItems,
  ownerKey, ownerOptions, paidShareLabel, urgencyOrder, urgencySummary, type DocRow, type Urgency,
} from '@/lib/sales-tables';
import { fmt, fmtDate } from '@/data';
import StatusPill from '@/components/sales/StatusPill';
import { fetchBookedInvoiceIds } from '@/lib/api/accounting';
import { useModules } from '@/lib/use-modules';

// Chips in the order of the groups. « En retard » keeps its key: the command box opens it.
const filtersFor = (today: string): StatusFilter<DocRow>[] => [
  { key: 'overdue', label: 'En retard',  match: r => docUrgency(r, today) === 'late' },
  { key: 'soon',    label: 'À échéance', match: r => docUrgency(r, today) === 'soon' },
  { key: 'waiting', label: 'En attente', match: r => docUrgency(r, today) === 'waiting' },
  { key: 'draft',   label: 'Brouillons', match: r => docUrgency(r, today) === 'draft' },
  { key: 'paid',    label: 'Payées',     match: r => r.kind === 'invoice' && docUrgency(r, today) === 'done' },
];
const GROUPS: { key: Urgency; label: string; collapsed?: boolean; foldedNote?: string }[] = [
  { key: 'late',    label: 'En retard' },
  { key: 'soon',    label: 'À échéance sous 7 j' },
  { key: 'waiting', label: 'En attente' },
  { key: 'draft',   label: 'Brouillons' },
  { key: 'done',    label: 'Réglé', collapsed: true, foldedNote: 'repliées' },
];
const TYPES = [{ key: 'invoice', label: 'Factures' }, { key: 'credit', label: 'Avoirs' }];
const NATURES = CREDIT_NATURES.map(n => ({ key: n.code, label: `${n.code} · ${n.label}` }));
const docKey = (r: DocRow) => r.kind === 'credit' ? r.key : r.id;

export interface InvoiceListProps {
  writable: boolean;
  onOpen: (id: string) => void;
  onDownload: (id: string) => void;
  /** An invoice's PDF is being made: other downloads wait. */
  downloading: boolean;
  /** Bumped to show the late invoices (command box). */
  showLate?: number;
  /** A draft just put in the trash: its row stays as a green line with « Annuler » for 8 s. */
  trashed?: Invoice;
}

export default function InvoiceList({ writable, onOpen, onDownload, downloading, showLate = 0, trashed }: InvoiceListProps) {
  const { invoices, setInvoices, payments, clientsMap, userId, userRole, orgId, orgSettings } = useApp();
  const creditNotes = useCreditNotes();
  const creditDrafts = useCreditNoteDrafts();
  const navigate = useNavigate();
  const today = todayISO();

  const invRows = useMemo(() => invoiceRows(invoices, payments, creditNotes), [invoices, payments, creditNotes]);
  const clientName = (id: string) => clientsMap[id]?.name ?? id;

  // « Encaisser » and « Relancer » without leaving the list. While a payment's green line
  // shows, its row keeps the place it had when « Encaisser » was clicked (`held`), then moves.
  const [held, setHeld] = useState<Map<string, DocRow>>(() => new Map());
  const release = (id: string) => setHeld(prev => {
    if (!prev.has(id)) return prev;
    const next = new Map(prev); next.delete(id); return next;
  });
  const pay = usePaymentFlow({ onExpire: c => release(c.invoiceId), onUndone: c => release(c.invoiceId) });
  const remind = useReminderFlow({ onDownloadPdf: onDownload });
  // The drafts just put in the trash. The page keeps their countdown (the row may be filtered out
  // meanwhile): once it runs out the row goes; nothing else to do, the draft is already in the trash.
  const bin = useDeferred<Invoice>(() => {});
  const { start: holdTrashed } = bin;
  useEffect(() => { if (trashed) holdTrashed(trashed.id, trashed); }, [trashed, holdTrashed]);
  const restore = async (inv: Invoice) => {
    let back: Invoice;
    try {
      back = await restoreInvoiceDraft(orgId, inv.id);
    } catch (err) {
      console.error('[restoreInvoiceDraft]', err);
      throw new Error(restoreRefusal(err));
    }
    setInvoices(prev => prev.some(i => i.id === back.id) ? prev : [back, ...prev]);
  };
  const binned = (id: string) => bin.of(id);
  const confirming = (r: DocRow) => r.kind === 'invoice' && !!(pay.confirmation(r.id) || remind.confirmation(r.id) || binned(r.id));
  // The dialog's « Retenues » need the invoice's VAT and net amount: its lines are read first
  // (as on the invoice page), then the dialog opens. If they cannot be read, it opens without them.
  const opening = useRef<string | null>(null);
  const encaisser = async (r: DocRow & { kind: 'invoice' }) => {
    if (opening.current) return;
    opening.current = r.id;
    setHeld(prev => new Map(prev).set(r.id, r));
    let withholding;
    try {
      const lines = orgId ? await fetchLineItems(orgId, { invoiceId: r.id }) : [];
      withholding = invoiceWithholding(lines, {
        discountPct: r.discountPct, taxRegime: orgSettings?.taxRegime, scenario: clientsMap[r.client]?.withholdingScenario,
      });
    } catch (err) {
      console.error('[fetchLineItems]', err);
    } finally {
      opening.current = null;
    }
    pay.open(paymentDialogInvoice(r, { payments, clientName: clientName(r.client), creditNotes, withholding }));
  };

  const [typeFilter, setTypeFilter] = useState('all');
  const [natureFilter, setNatureFilter] = useState('all');
  const { confirmations } = pay;
  // While a green line shows, the strip counts what the table shows (the row held in place, its
  // payment not in yet): figures, group headers, chips and footer all move together when it goes
  const strip = useMemo(() => {
    const paying = new Map(confirmations.map(c => [c.invoiceId, c.paymentId]));
    const stripRows = invRows.map(r => { const h = held.get(r.id); return paying.has(r.id) && h?.kind === 'invoice' ? h : r; });
    const newIds = new Set(paying.values());
    const stripPayments = newIds.size ? payments.filter(p => !newIds.has(p.id)) : payments;
    return invoiceStripItems(invoiceMonthFigures(stripRows, stripPayments, today), id => clientsMap[id]?.name ?? id);
  }, [invRows, payments, confirmations, held, clientsMap, today]);
  const rows = useMemo(() => {
    // Two queries: a draft issued between them shows once, as issued
    const issuedIds = new Set(creditNotes.map(c => c.id));
    // A draft in the trash keeps its row, where it was, while its green line shows
    const live = new Set(invRows.map(r => r.id));
    const binRows = invoiceRows(bin.pending.map(d => d.item).filter(i => !live.has(i.id)), [], []);
    const withBin = [...invRows];
    for (const b of binRows) {
      const at = withBin.findIndex(r => r.status === 'draft' && r.issued <= b.issued);
      withBin.splice(at < 0 ? withBin.length : at, 0, b);
    }
    const all = docRows(withBin, [...creditDrafts.filter(d => !issuedIds.has(d.id)), ...creditNotes], invoices)
      .map(r => (r.kind === 'invoice' && confirmations.some(c => c.invoiceId === r.id) && held.get(r.id)) || r);
    return urgencyOrder(all.filter(r => (typeFilter === 'all' || r.kind === typeFilter)
      && (typeFilter !== 'credit' || natureFilter === 'all' || (r.kind === 'credit' && r.creditNote.nature === natureFilter))), today);
  }, [invRows, creditDrafts, creditNotes, invoices, typeFilter, natureFilter, confirmations, held, today, bin.pending]);
  const groups = useMemo<RowGroup<DocRow>[]>(() => GROUPS.map(g => ({
    ...g, match: r => docUrgency(r, today) === g.key, summary: rs => urgencySummary(g.key, rs),
  })), [today]);
  // « Responsable » (PRO-172): members start on their own records
  const { managesOrg, credits, postable } = usePermissions();
  const team = useTeam(managesOrg);
  const { reassign, busy: reassigning } = useReassign();
  const [ownerFilter, setOwnerFilter] = useState('all');
  const ownerChoices = useMemo(() => ownerOptions(rows), [rows]);
  const ownedRows = useMemo(
    () => ownerFilter === 'all' ? rows : rows.filter(r => ownerKey(r) === ownerFilter),
    [rows, ownerFilter],
  );
  // « Comptabilité » (PRO-174): for the roles that post entries, when accounting is on
  const { accounting: accountingOn } = useModules();
  const showBooks = postable && accountingOn;
  const [booked, setBooked] = useState<Set<string> | null>(null);
  const issuedKey = useMemo(() => invoices.filter(i => i.status !== 'draft').map(i => i.id).join(','), [invoices]);
  useEffect(() => {
    if (!showBooks || !orgId) return;
    let live = true;
    fetchBookedInvoiceIds(orgId)
      .then(ids => { if (live) setBooked(ids); })
      .catch(err => console.error('[fetchBookedInvoiceIds]', err));
    return () => { live = false; };
  }, [showBooks, orgId, issuedKey]);
  const filters = useMemo(() => showBooks
    ? [...filtersFor(today), { key: 'unbooked', label: 'À comptabiliser', match: (r: DocRow) => bookingStatus(r, booked)?.tone === 'wait' }]
    : filtersFor(today), [showBooks, booked, today]);
  // Members only see their own records (the database filters them): no « Toute l'équipe » switch or Responsable filter
  const onlyOwn = userRole === 'member';
  const mine = useMemo(() => ({
    label: 'Mes factures', isMine: (r: { ownerId?: string }) => r.ownerId === userId, defaultOn: userRole === 'member',
  }), [userId, userRole]);
  const search = useMemo(() => ({
    placeholder: 'N°, client, objet ou motif…',
    text: (r: DocRow) => r.kind === 'credit'
      ? `${creditNoteRef(r.creditNote)} avoir ${r.creditNote.nature ?? ''} ${r.origin ? invoiceRef(r.origin) : r.creditNote.invoiceId} ${clientsMap[r.client]?.name ?? r.client} ${r.creditNote.reason}`
      : `${invoiceRef(r)} ${r.id} ${clientsMap[r.client]?.name ?? r.client} ${r.subject}`,
  }), [clientsMap]);
  const credited = (r: DocRow) => r.kind === 'credit' ? r.creditNote : null;
  const openRow = (r: DocRow) => {
    if (confirming(r)) return; // a click on the green line isn't a click on the invoice
    if (r.kind === 'invoice') { onOpen(r.id); return; }
    const cn = r.creditNote;
    if (cn.status === 'draft' && credits) navigate(`/credit-notes/${cn.id}/edit`);
    else navigate(`/invoices/${cn.invoiceId}`);
  };

  // The green line covers the row (see InvoiceList.css): its cells stay under it, hidden, so the
  // columns keep their widths
  const confirmCell = (r: DocRow) => r.kind === 'invoice' && (
    <>
      <span className="inv-confirm-space" aria-hidden="true" />
      <div className="inv-confirm">{pay.renderConfirm(r.id) ?? remind.renderConfirm(r.id) ?? trashedConfirm(r.id)}</div>
    </>
  );
  const trashedConfirm = (id: string) => {
    const d = binned(id);
    if (!d) return null;
    return (
      <ConfirmRow
        key={d.n}
        {...trashedLine(clientName(d.item.client), d.item.amount)}
        countdown={bin.countdownOf(d)}
        onUndo={async () => { await restore(d.item); bin.cancel(d); }}
        onExpire={() => bin.cancel(d)}
      />
    );
  };
  const cover = (cell: (r: DocRow) => ReactNode) => (r: DocRow) => (confirming(r)
    ? <span className="inv-covered" aria-hidden="true">{cell(r)}</span>
    : cell(r));

  const rowBar = (r: DocRow) => {
    if (r.kind !== 'invoice' || r.status === 'draft') return null;
    const ref = invoiceRef(r);
    const open = r.balance > 0 && r.status !== 'paid';
    return (
      <IconBar label={`Actions pour ${ref}`} className="inv-ib">
        {open && writable && <IconButton icon="cash" label="Encaisser" onClick={() => void encaisser(r)} />}
        {open && writable && (
          <IconButton
            icon="bell" label="Relancer" onClick={() => remind.open(r.id)}
            disabled={remind.preparing !== null} hint={remind.preparing === r.id ? 'Préparation…' : 'Patientez'}
          />
        )}
        <IconButton icon="download" label="PDF" onClick={() => onDownload(r.id)} disabled={downloading} hint="PDF en cours…" />
      </IconBar>
    );
  };

  const columns: Column<DocRow>[] = [
    {
      key: 'number', header: 'N°', width: '170px',
      cell: r => {
        if (confirming(r)) return confirmCell(r);
        const cn = credited(r);
        if (cn) {
          return (
            <span className="dt-doc">
              {cn.status === 'draft' ? <span className="dt-muted">Brouillon d’avoir</span> : <b className="dt-ref">{creditNoteRef(cn)}</b>}
              <small className="dt-credit-of">Avoir{cn.nature ? ` ${cn.nature}` : ''} · sur {r.kind === 'credit' && r.origin ? invoiceRef(r.origin) : cn.invoiceId}</small>
            </span>
          );
        }
        return r.kind === 'invoice' && r.status === 'draft'
          ? <b className="dt-muted"><span aria-hidden="true">—</span><span className="sr-only">Brouillon</span></b>
          : <b className="dt-ref">{r.kind === 'invoice' ? invoiceRef(r) : ''}</b>;
      },
    },
    { key: 'client', header: 'Client', cell: cover(r => <span className="inv-nowrap">{clientName(r.client)}</span>) },
    { key: 'subject', header: 'Objet ou motif', cell: cover(r => <span className="dt-clip">{r.kind === 'credit' ? r.creditNote.reason || '—' : r.subject}</span>) },
    { key: 'owner', header: 'Responsable', hidden: onlyOwn, cell: cover(r => r.ownerName ? <span className="inv-nowrap">{r.ownerName}</span> : <span className="dt-muted">—</span>) },
    {
      key: 'due', header: 'Échéance',
      cell: cover(r => {
        if (r.kind === 'invoice' && r.status === 'draft') return <span>—</span>;
        if (r.kind === 'credit') return <span className="dt-muted">—</span>;
        const u = docUrgency(r, today);
        if (u === 'done') return <span className="inv-nowrap">{fmtDate(r.due)}</span>;
        const hint = dueHint(r.due, today);
        return (
          <span className="inv-two">
            <span className={u === 'late' ? 'dt-late inv-strong' : undefined}>{fmtDate(r.due)}</span>
            <span className={`dt-sub${hint.late ? ' dt-late' : ''}`}>{hint.text}</span>
          </span>
        );
      }),
    },
    { key: 'amount', header: 'Montant TTC', align: 'right', cell: cover(r => r.kind === 'credit' ? <span className="dt-credit-amt">− {fmt(r.creditNote.amount)}</span> : fmt(r.amount)) },
    {
      key: 'balance', header: 'Reste dû', align: 'right',
      cell: cover(r => {
        if (r.kind === 'invoice' && r.status === 'draft') return <span>—</span>;
        if (r.kind === 'credit' || r.balance === 0) return <span className="dt-muted">—</span>;
        const late = docUrgency(r, today) === 'late';
        const share = paidShareLabel(r);
        const amount = <b className={late ? 'dt-late' : undefined}>{fmt(r.balance)}</b>;
        return share ? <span className="inv-two">{amount}<span className="dt-sub">{share}</span></span> : amount;
      }),
    },
    {
      key: 'status', header: 'Statut', width: '160px',
      cell: cover(r => {
        const pill = r.kind === 'credit'
          ? <StatusPill tone={r.creditNote.status === 'draft' ? 'draft' : 'muted'} label={r.creditNote.status === 'draft' ? 'Brouillon' : 'Avoir émis'} />
          : <StatusPill {...invoiceListStatus(r, today)} />;
        const bar = rowBar(r);
        return bar ? <span className="inv-status">{pill}{bar}</span> : pill;
      }),
    },
    ...(showBooks ? [{
      key: 'books', header: 'Comptabilité',
      cell: cover((r: DocRow) => { const b = bookingStatus(r, booked); return b ? <StatusPill {...b} /> : <span className="dt-muted">—</span>; }),
    }] : []),
  ];

  // What's still due on the rows shown, and how much of it is late
  const footer = (shown: DocRow[]) => {
    let due = 0, late = 0;
    for (const r of shown) {
      if (r.kind !== 'invoice') continue;
      due += r.balance;
      if (docUrgency(r, today) === 'late') late += r.balance;
    }
    return <>Reste dû <b>{fmt(due)}&nbsp;F&nbsp;CFA</b>{late > 0 && <> · <span className="dt-late">dont {fmt(late)} en retard</span></>}</>;
  };

  return (
    <>
      <SummaryStrip items={strip} />
      <DataTable
        key={showLate}
        initialFilter={showLate ? 'overdue' : undefined}
        caption="Factures"
        rows={ownedRows}
        rowKey={docKey}
        rowLabel={r => r.kind === 'credit'
          ? (r.creditNote.status === 'draft' ? 'le brouillon d’avoir' : `l’avoir ${creditNoteRef(r.creditNote)}`)
          : r.status === 'draft' ? `le brouillon ${r.subject}` : `la facture ${invoiceRef(r)}`}
        noun={typeFilter === 'credit' ? { one: 'avoir', many: 'avoirs' } : typeFilter === 'invoice' ? { one: 'facture', many: 'factures' } : { one: 'document', many: 'documents' }}
        columns={columns}
        filters={filters}
        allLabel="Tous"
        groups={groups}
        search={search}
        onRowClick={openRow}
        mine={onlyOwn ? undefined : mine}
        toolbarExtra={<>
          <OwnerFilter label="Type" options={TYPES} value={typeFilter} onChange={t => { setTypeFilter(t); if (t !== 'credit') setNatureFilter('all'); }} />
          {typeFilter === 'credit' && <OwnerFilter label="Nature" options={NATURES} value={natureFilter} onChange={setNatureFilter} />}
          {!onlyOwn && <OwnerFilter options={ownerChoices} value={ownerFilter} onChange={setOwnerFilter} />}
        </>}
        selectable={managesOrg}
        bulkActions={(selected, clear) => (
          <ReassignControl
            team={team}
            busy={reassigning}
            onAssign={id => {
              const name = team.find(m => m.id === id)?.name ?? '';
              // Credit notes follow their invoice's « Responsable »
              const ids = selected.flatMap(r => r.kind === 'invoice' ? [r.id] : []);
              void reassign('invoices', ids, id, name).then(ok => { if (ok) clear(); });
            }}
          />
        )}
        footerSummary={footer}
        emptyMessage={invoices.length === 0 ? 'Aucune facture pour le moment. Créez votre première facture.' : 'Aucune facture ne correspond.'}
      />
      {pay.dialog}
      {remind.dialog}
    </>
  );
}
