// /admin/paiements (PRO-250): every subscription payment received, across organisations.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import Page from '@/components/Page';
import DataTable, { SummaryStrip, type Column, type StatusFilter } from '@/components/DataTable';
import { useApp } from '@/context/AppContext';
import { AdminError, fetchAdminPayments } from '@/lib/api/admin';
import { METHOD_LABEL, PAYMENTS_CSV_HEADER, adminErrorMessage, paymentFigures, paymentsCsvRows, type AdminPayment, type PaymentMethod } from '@/lib/admin';
import { PLAN_LABELS } from '@/lib/plans';
import { todayISO } from '@/lib/invoice-status';
import { csvBlob } from '@/lib/csv';
import { downloadBlob } from '@/lib/download';
import { fmtDay } from '@/lib/admin-format';

const SUBTITLE = 'Les paiements d’abonnement reçus et saisis par l’équipe Billio, toutes entreprises confondues.';
const METHODS: PaymentMethod[] = ['mobile_money', 'cheque', 'cash', 'transfer'];
const FILTERS: StatusFilter<AdminPayment>[] = METHODS.map(m => ({ key: m, label: METHOD_LABEL[m], match: p => p.method === m }));
const SEARCH = { placeholder: 'Entreprise, IFU ou référence…', text: (p: AdminPayment) => `${p.orgName} ${p.orgIfu} ${p.reference} ${p.bank}` };
const fcfa = (n: number) => n.toLocaleString('fr-FR');

export default function AdminPaymentsPage() {
  const navigate = useNavigate();
  const { showToast } = useApp();
  const [rows, setRows] = useState<AdminPayment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef<AdminPayment[]>([]);

  const load = useCallback(() => {
    setError(null);
    fetchAdminPayments()
      .then(setRows)
      .catch(err => setError(adminErrorMessage(err instanceof AdminError ? err.hint : undefined)));
  }, []);
  useEffect(load, [load]);

  const today = todayISO();
  const figures = useMemo(() => paymentFigures(rows ?? [], today), [rows, today]);

  const columns = useMemo<Column<AdminPayment>[]>(() => [
    { key: 'date', header: 'Reçu le', width: '120px', cell: p => fmtDay(p.receivedOn) },
    { key: 'org', header: 'Entreprise', cell: p => <b className="dt-clip">{p.orgName}</b> },
    { key: 'ifu', header: 'IFU', width: '120px', cell: p => p.orgIfu ? <span className="dt-ref">{p.orgIfu}</span> : <span className="dt-muted">—</span> },
    { key: 'plan', header: 'Plan', width: '100px', cell: p => PLAN_LABELS[p.plan] ?? p.plan },
    { key: 'method', header: 'Moyen', width: '190px', cell: p => <span className="adm-cell">{METHOD_LABEL[p.method] ?? p.method}{(p.bank || p.reference) && <span className="dt-sub">{[p.bank, p.reference].filter(Boolean).join(' · ')}</span>}</span> },
    { key: 'amount', header: 'Montant (F CFA)', align: 'right', width: '140px', cell: p => <b>{fcfa(p.amount)}</b> },
    { key: 'period', header: 'Période payée', width: '220px', cell: p => <>du {fmtDay(p.periodFrom)} au {fmtDay(p.periodTo)}</> },
    { key: 'by', header: 'Saisi par', width: '120px', cell: p => p.byName || <span className="dt-muted">—</span> },
  ], []);

  const exportCsv = () => {
    if (!shown.current.length) { showToast('Aucun paiement à exporter.', true); return; }
    downloadBlob(csvBlob(PAYMENTS_CSV_HEADER, paymentsCsvRows(shown.current)), `paiements-abonnements-${today}.csv`);
  };

  return (
    <Page
      title="Paiements"
      subtitle={SUBTITLE}
      status={error ? 'error' : rows ? 'ready' : 'loading'}
      skeleton={{ variant: 'table-only', rows: 8 }}
      errorMessage={error}
      onRetry={load}
      actions={<button className="btn" onClick={exportCsv}><Icon name="download" ariaHidden /> Exporter</button>}
    >
      {rows && (
        <>
          <SummaryStrip items={[
            { label: 'Encaissé ce mois', value: fcfa(figures.month), unit: 'F CFA', note: `${figures.monthCount} paiement${figures.monthCount > 1 ? 's' : ''}` },
            { label: `Encaissé en ${today.slice(0, 4)}`, value: fcfa(figures.year), unit: 'F CFA' },
            { label: 'Paiements saisis', value: rows.length, note: 'depuis le début' },
          ]} />
          <DataTable
            caption="Paiements d’abonnement"
            rows={rows}
            rowKey={p => p.id}
            rowLabel={p => `${p.orgName}, ${fmtDay(p.receivedOn)}`}
            noun={{ one: 'paiement', many: 'paiements' }}
            allLabel="Tous"
            columns={columns}
            filters={FILTERS}
            search={SEARCH}
            onRowClick={p => navigate(`/admin/${p.orgId}`)}
            onShownChange={list => { shown.current = list; }}
            footerSummary={list => <>{fcfa(list.reduce((n, p) => n + p.amount, 0))} F CFA</>}
            emptyMessage={rows.length ? 'Aucun paiement ne correspond.' : 'Aucun paiement saisi. Un paiement se saisit depuis la fiche d’une entreprise.'}
          />
        </>
      )}
    </Page>
  );
}
