// The dashboard of the ERP look (PRO-164, reworked in lot 2): one hero figure,
// the cash collected over the period, against the same date one year before;
// the chart with last year's bars; three small cards; « Ça vous attend », what
// waits for the user sorted by urgency, acted on in place; and the latest
// invoices. Members see their own records only (the database filters them), so
// their dashboard is theirs.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import Page from '@/components/Page';
import { PageSkeleton } from '@/components/SkeletonLoader';
import DataTable, { type Column } from '@/components/DataTable';
import StatusPill from '@/components/sales/StatusPill';
import CashChart from '@/components/dashboard/CashChart';
import FigureCards from '@/components/dashboard/FigureCards';
import WaitingList from '@/components/dashboard/WaitingList';
import '@/components/dashboard/dashboard.css';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { useCreditNotes } from '@/lib/use-credit-notes';
import { useModules } from '@/lib/use-modules';
import { useReminderFlow } from '@/lib/use-reminder-flow';
import { useIncomingSettleFlow } from '@/lib/use-incoming-settle-flow';
import { withIntent } from '@/lib/command-intent';
import { invoiceRef } from '@/lib/invoice-number';
import { todayISO } from '@/lib/invoice-status';
import { invoiceRowStatus, invoiceRows, type InvoiceRow } from '@/lib/sales-tables';
import { cashSeries, invoicesToChase, periodFigures, type Period } from '@/lib/dashboard-periods';
import {
  assistantComment, biggestPayment, cashComparison, figureCards, money, periodWords, waitingItems, type WaitItem,
} from '@/lib/dashboard-summary';
import { fetchIncomingPayments, type IncomingPayment } from '@/lib/api/incoming-payments';
import { fmt, fmtDate, fmtDateLong } from '@/data';

const PERIODS: { key: Period; label: string }[] = [
  { key: 'month', label: 'Mois' },
  { key: 'quarter', label: 'Trimestre' },
  { key: 'year', label: 'Année' },
];

export default function DashboardV2Page() {
  const { orgId, invoices, payments, quotes, clientsMap, orgSettings, loading } = useApp();
  const { writable } = usePermissions();
  const { assistant } = useModules();
  const navigate = useNavigate();
  const creditNotes = useCreditNotes();
  const [period, setPeriod] = useState<Period>('month');
  // Invoices reminded from here: their line goes once its confirmation is over
  const [reminded, setReminded] = useState<Set<string>>(() => new Set());
  const remind = useReminderFlow({ onExpire: c => setReminded(prev => new Set(prev).add(c.invoiceId)) });
  const [incoming, setIncoming] = useState<IncomingPayment[]>([]);
  // A payment settled here keeps its place (as its green line) until the line goes; then it is matched
  const settle = useIncomingSettleFlow({
    creditNotes,
    onExpire: c => setIncoming(prev => prev.map(p => p.id === c.incomingId ? { ...p, status: 'matched', invoiceId: c.invoiceId, paymentId: c.paymentId } : p)),
    // Refused as out of date (someone else settled it, it is gone, a colleague's): its line goes
    onStale: id => setIncoming(prev => prev.filter(p => p.id !== id)),
  });
  // Keyed on the date too, so a dashboard left open past midnight recomputes
  const today = todayISO();

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    fetchIncomingPayments(orgId)
      .then(r => { if (!cancelled) setIncoming(r); })
      .catch(err => console.error('[fetchIncomingPayments]', err));
    return () => { cancelled = true; };
  }, [orgId]);

  const clientName = (code: string) => clientsMap[code]?.name ?? code;
  const f = useMemo(() => periodFigures(invoices, payments, creditNotes, period, today), [invoices, payments, creditNotes, period, today]);
  const bars = useMemo(() => cashSeries(payments, period, today), [payments, period, today]);
  const toChase = useMemo(() => invoicesToChase(invoices, payments, creditNotes, today), [invoices, payments, creditNotes, today]);
  const waiting = useMemo(() => {
    const refs = new Map(invoices.map(i => [i.id, invoiceRef(i)]));
    return waitingItems({
      chase: toChase.filter(c => !reminded.has(c.invoice.id)),
      incoming, invoices, quotes, today,
      clientName: code => clientsMap[code]?.name ?? code,
      invoiceRef: id => refs.get(id) ?? null,
    });
  }, [toChase, reminded, incoming, invoices, quotes, today, clientsMap]);
  const latest = useMemo(
    () => invoiceRows(invoices, payments, creditNotes).sort((a, b) => b.issued.localeCompare(a.issued)).slice(0, 8),
    [invoices, payments, creditNotes],
  );

  if (loading) return <PageSkeleton title="Tableau de bord" variant="dashboard" />;

  const [, tm, td] = today.split('-');
  const asOf = `au ${td}/${tm}`;
  const year = Number(today.slice(0, 4));
  const sameYear = bars.every(b => b.year === year);
  const unit = period === 'quarter' ? 'trimestre' : 'mois';
  const legend = sameYear
    ? { current: String(year), previous: `Même ${unit} ${year - 1}` }
    : { current: 'Encaissé', previous: 'Un an avant' };
  const cmp = cashComparison(f, period, today);
  const biggest = biggestPayment(payments, f.ranges.current);
  const comment = assistant ? assistantComment(f, period, today, {
    biggest: biggest && { client: clientName(biggest.client), amount: biggest.amount, date: biggest.date },
    oldestLate: toChase[0] && { client: clientName(toChase[0].invoice.client), daysLate: toChase[0].daysLate },
  }) : null;

  const act = (it: WaitItem) => {
    if (it.kind === 'remind' && it.invoiceId) remind.open(it.invoiceId);
    else if (it.kind === 'reconcile') {
      const p = it.incomingId && it.settleable ? incoming.find(x => x.id === it.incomingId) : undefined;
      if (writable && p) settle.open(p);
      else navigate('/payments');
    }
    else if (it.kind === 'drafts') navigate(it.invoiceId ? `/invoices/${it.invoiceId}` : '/invoices');
    else if (it.kind === 'quote' && it.quoteId) navigate(`/invoices/new?quote=${encodeURIComponent(it.quoteId)}`);
  };
  const busyKey = remind.preparing ? `remind-${remind.preparing}` : null;

  const columns: Column<InvoiceRow>[] = [
    { key: 'n', header: 'N°', width: '140px', cell: r => r.status === 'draft' ? <span className="dt-muted">Brouillon</span> : <b className="dt-ref">{invoiceRef(r)}</b> },
    { key: 'client', header: 'Client', cell: r => clientName(r.client) },
    { key: 'subject', header: 'Objet', cell: r => <span className="dt-clip">{r.subject}</span> },
    { key: 'issued', header: 'Émission', cell: r => fmtDate(r.issued) },
    { key: 'amount', header: 'Montant TTC', align: 'right', cell: r => fmt(r.amount) },
    { key: 'balance', header: 'Reste dû', align: 'right', cell: r => r.balance ? <b>{fmt(r.balance)}</b> : <span className="dt-muted">—</span> },
    { key: 'status', header: 'Statut', cell: r => <StatusPill {...invoiceRowStatus(r, today)} /> },
  ];

  return (
    <Page
      title="Tableau de bord"
      subtitle={<>{orgSettings.name ? `${orgSettings.name} · ` : ''}données au {fmtDateLong(today)}</>}
      actions={writable && (
        <button className="btn btn-primary" onClick={() => navigate('/invoices', withIntent({ command: 'new-invoice' }))}>
          <Icon name="plus" ariaHidden /> Nouvelle facture
        </button>
      )}
    >
      <div className="db-grid">
        <div className="db-col">
          <FigureCards cards={figureCards(f, period, today)} />
          <section className="db-card db-hero" aria-labelledby="db-hero-label">
            <div className="db-hero-top">
              <div className="db-hero-figure">
                <h2 id="db-hero-label" className="db-hero-label">Encaissé {periodWords(period, today)}</h2>
                <div className="db-hero-value"><b>{fmt(f.collected)}</b><small>F CFA</small></div>
                <div className="db-hero-sub">
                  {f.invoiced === 0
                    ? <>rien facturé {periodWords(period, today)}</>
                    : f.collectedPct === null
                      ? <>{money(f.invoiced)} facturés {periodWords(period, today)}</>
                      : <><b>{f.collectedPct}{'\u00a0'}%</b> des {money(f.invoiced)} facturés</>}
                </div>
              </div>
              <div className="dt-switch" role="group" aria-label="Période">
                {PERIODS.map(x => (
                  <button key={x.key} type="button" aria-pressed={period === x.key} onClick={() => setPeriod(x.key)}>{x.label}</button>
                ))}
              </div>
            </div>
            <CashChart bars={bars} caption={`Encaissé par ${unit}, avec le même ${unit} un an avant`} asOf={asOf} legend={legend} />
            {comment ? (
              <p className="db-ai">
                <span className="db-ai-mark" aria-hidden="true">✦</span>
                <span><b>{comment.lead}</b> {comment.rest}</span>
              </p>
            ) : (
              <p className="db-compare" title={`${cmp.lead} ${cmp.rest}`}>{cmp.lead} {cmp.rest}</p>
            )}
          </section>
        </div>
        <div className="db-col">
          <WaitingList
            items={waiting}
            writable={writable}
            onAction={act}
            busyKey={busyKey}
            confirm={it => it.kind === 'remind' && it.invoiceId ? remind.renderConfirm(it.invoiceId, { countdownHint: true })
              : it.kind === 'reconcile' && it.incomingId ? settle.renderConfirm(it.incomingId)
              : null}
            onSeeAll={() => navigate('/invoices', toChase.length ? withIntent({ command: 'show-late' }) : undefined)}
          />
        </div>
      </div>

      <div className="db-card db-latest">
        <h2>Dernières factures</h2>
        <button type="button" className="dt-linkcell" onClick={() => navigate('/invoices')}>Toutes les factures</button>
      </div>
      <DataTable
        caption="Dernières factures"
        rows={latest}
        rowKey={r => r.id}
        rowLabel={r => r.status === 'draft' ? `le brouillon ${r.subject}` : `la facture ${invoiceRef(r)}`}
        noun={{ one: 'facture', many: 'factures' }}
        columns={columns}
        onRowClick={r => navigate(`/invoices/${r.id}`)}
        pageSize={8}
        emptyMessage="Aucune facture pour le moment."
      />
      {remind.dialog}
      {settle.dialog}
    </Page>
  );
}
