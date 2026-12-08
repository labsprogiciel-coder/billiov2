// The payments table of Paiements (PRO-165, lot 2): chips by method with their
// counts, « À rapprocher » first, « En attente ou échoués » next and « Rapprochés »
// folded last, and « Rapprocher » as the row's icon button, which leaves a green line with « Annuler » in place.
// The figures above it and « Relevé » live in the page.

import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import DataTable, { type Column, type RowGroup } from '@/components/DataTable';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { invoiceRef } from '@/lib/invoice-number';
import { paymentAuthor, paymentAuthorOptions, reconcileStatus } from '@/lib/sales-tables';
import { PAY_METHOD_LABEL } from '@/lib/payment-form';
import { methodFilters, paymentsSummary } from '@/lib/payments-page';
import { useReconcileFlow } from '@/lib/use-reconcile-flow';
import ReconcileCell from '@/components/sales/ReconcileCell';
import { OwnerFilter } from '@/components/owner/OwnerControls';
import { fmt, fmtDate } from '@/data';
import type { Payment } from '@/lib/schemas';
import './payments.css';

const GROUPS: RowGroup<Payment>[] = [
  { key: 'to_match', label: 'À rapprocher', match: p => reconcileStatus(p) === 'to_match', summary: paymentsSummary },
  // Still waiting (pending or failed): before the folded done group, which always comes last
  { key: 'not_done', label: 'En attente ou échoués', match: p => reconcileStatus(p) === 'none' },
  { key: 'matched', label: 'Rapprochés', match: p => reconcileStatus(p) === 'matched', summary: paymentsSummary, collapsed: true, foldedNote: 'repliés' },
];

export default function PaymentList({ onShownChange }: { onShownChange: (shown: Payment[]) => void }) {
  const { payments, invoices, clientsMap } = useApp();
  const { postable } = usePermissions();
  const navigate = useNavigate();
  // Payments point to the invoice's internal id; show its legal number
  const invRef = useMemo(() => {
    const byId = new Map(invoices.map(i => [i.id, invoiceRef(i)]));
    return (id: string) => byId.get(id);
  }, [invoices]);
  const clientName = (id: string) => clientsMap[id]?.name ?? id;
  const reco = useReconcileFlow(p => ({ clientName: clientsMap[p.client]?.name ?? p.client, invoiceRef: invRef(p.inv) }));

  // « Saisi par » filter (PRO-173)
  const [author, setAuthor] = useState('all');
  const authorChoices = useMemo(() => paymentAuthorOptions(payments), [payments]);
  const { held } = reco;
  const rows = useMemo(() => {
    const mine = author === 'all' ? payments : payments.filter(p => paymentAuthor(p) === author);
    // A row whose green line shows stays in the group it was in
    return mine.map(p => held(p.id) ?? p);
  }, [payments, author, held]);
  const filters = useMemo(() => methodFilters(payments), [payments]);
  // Stable between renders: the table recomputes its rows when this changes,
  // and reports them to the page (onShownChange), which would render again
  const search = useMemo(() => ({
    placeholder: 'Référence, client ou facture…',
    text: (p: Payment) => `${p.ref} ${clientsMap[p.client]?.name ?? p.client} ${invRef(p.inv) ?? p.inv} ${PAY_METHOD_LABEL[p.method]}`,
  }), [clientsMap, invRef]);

  // The green line covers the row (payments.css): its other cells stay empty under it
  const cover = (cell: (p: Payment) => ReactNode) => (p: Payment) => (reco.confirming(p.id) ? null : cell(p));
  const columns: Column<Payment>[] = [
    {
      key: 'date', header: 'Date', width: '110px',
      cell: p => reco.confirming(p.id)
        ? <><span className="pl-confirm-space" aria-hidden="true" /><div className="pl-confirm">{reco.renderConfirm(p.id)}</div></>
        : <span className="pl-nowrap">{fmtDate(p.date)}</span>,
    },
    { key: 'client', header: 'Client', cell: cover(p => <span className="pl-nowrap">{clientName(p.client)}</span>) },
    {
      key: 'invoice', header: 'Facture',
      cell: cover(p => {
        const ref = invRef(p.inv);
        return ref
          ? <button type="button" className="dt-linkcell" onClick={() => navigate(`/invoices/${p.inv}`)} aria-label={`Ouvrir la facture ${ref}`}>{ref}</button>
          : <span className="dt-muted">{p.inv}</span>;
      }),
    },
    { key: 'ref', header: 'Référence', cell: cover(p => <span className="pl-nowrap">{p.source === 'online' ? <span className="dt-muted">en ligne (PI-SPI)</span> : (p.ref || <span className="dt-muted">—</span>)}</span>) },
    { key: 'method', header: 'Méthode', cell: cover(p => <span className="pl-method">{PAY_METHOD_LABEL[p.method]}</span>) },
    { key: 'by', header: 'Saisi par', cell: cover(p => <span className="pl-nowrap">{p.source === 'online' || !p.createdByName ? <span className="dt-muted">{paymentAuthor(p)}</span> : p.createdByName}</span>) },
    { key: 'amount', header: 'Montant', align: 'right', cell: cover(p => <b className={p.status === 'completed' ? undefined : 'dt-muted'}>{fmt(p.amount)}</b>) },
    {
      key: 'reco', header: 'Rapprochement', width: '150px',
      cell: cover(p => (
        <ReconcileCell
          payment={p}
          onToggle={postable ? next => reco.toggle(p, next) : undefined}
          busy={reco.busy !== null}
        />
      )),
    },
  ];

  return (
    <DataTable
      caption="Paiements"
      rows={rows}
      toolbarExtra={<OwnerFilter label="Saisi par" options={authorChoices} value={author} onChange={setAuthor} />}
      rowKey={p => p.id}
      rowLabel={p => `le paiement du ${fmtDate(p.date)}`}
      noun={{ one: 'paiement', many: 'paiements' }}
      allLabel="Tous"
      columns={columns}
      filters={filters}
      groups={GROUPS}
      search={search}
      footerSummary={shown => <>Encaissé <b>{fmt(shown.filter(p => p.status === 'completed').reduce((s, p) => s + p.amount, 0))}{'\u00a0'}F{'\u00a0'}CFA</b></>}
      emptyMessage={payments.length === 0 ? 'Aucun paiement pour le moment. Les paiements reçus apparaîtront ici.' : 'Aucun paiement ne correspond.'}
      onShownChange={onShownChange}
    />
  );
}
