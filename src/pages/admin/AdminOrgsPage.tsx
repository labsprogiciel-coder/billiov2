// /admin (PRO-250): every organisation on Billio, the month's figures, search and filters.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Page from '@/components/Page';
import DataTable, { SummaryStrip, type Column, type StatusFilter } from '@/components/DataTable';
import { fetchAdminOrgs, fetchAdminOverview, AdminError } from '@/lib/api/admin';
import { ORG_STATE_CLASS, adminErrorMessage, stateText, subscriptionEnd, type AdminOrg, type AdminOverview } from '@/lib/admin';
import { PLAN_LABELS } from '@/lib/plans';
import { todayISO } from '@/lib/invoice-status';
import { fmtDay, fmtAgo } from '@/lib/admin-format';

const SUBTITLE = 'Tous les comptes clients de Billio. Visible par l’équipe Billio seulement.';

const FILTERS: StatusFilter<AdminOrg>[] = [
  { key: 'paying',    label: 'Payantes',   match: o => o.state === 'paid' || o.state === 'due' },
  { key: 'trial',     label: 'En essai',   match: o => o.state === 'trial' },
  { key: 'due',       label: 'À échéance', match: o => o.state === 'due' },
  { key: 'expired',   label: 'Échues',     match: o => o.state === 'expired' },
  { key: 'suspended', label: 'Suspendues', match: o => o.state === 'suspended' },
];
const SEARCH = { placeholder: 'Nom, IFU, pays, e-mail…', text: (o: AdminOrg) => `${o.name} ${o.ifu} ${o.country} ${o.email} ${o.phone} ${o.phone.replace(/\s/g, '')}` };

export default function AdminOrgsPage() {
  const navigate = useNavigate();
  const [orgs, setOrgs] = useState<AdminOrg[] | null>(null);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    Promise.all([fetchAdminOrgs(), fetchAdminOverview()])
      .then(([list, figures]) => { setOrgs(list); setOverview(figures); })
      .catch(err => setError(adminErrorMessage(err instanceof AdminError ? err.hint : undefined)));
  }, []);
  useEffect(load, [load]);

  const today = todayISO();
  const columns = useMemo<Column<AdminOrg>[]>(() => [
    { key: 'name', header: 'Entreprise', cell: o => <b className="dt-clip">{o.name}</b> },
    { key: 'ifu', header: 'IFU', width: '120px', cell: o => o.ifu ? <span className="dt-ref">{o.ifu}</span> : <span className="dt-muted">—</span> },
    { key: 'country', header: 'Pays', width: '130px', cell: o => o.country || <span className="dt-muted">—</span> },
    { key: 'plan', header: 'Plan', width: '100px', cell: o => PLAN_LABELS[o.plan] },
    { key: 'state', header: 'État', width: '170px', cell: o => <span className={`dt-status ${ORG_STATE_CLASS[o.state]}`}>{stateText(o, today)}</span> },
    { key: 'until', header: 'Payé jusqu’au', width: '130px', cell: o => {
      const end = subscriptionEnd(o);
      return end ? fmtDay(end) : <span className="dt-muted">{o.plan === 'solo' ? '—' : 'Sans échéance'}</span>;
    } },
    { key: 'invoices', header: 'Factures ce mois', align: 'right', width: '130px', cell: o => o.invoicesMonth },
    { key: 'members', header: 'Équipe', align: 'right', width: '80px', cell: o => o.members },
    { key: 'last', header: 'Dernière activité', width: '150px', cell: o => o.lastActivity ? <span className="dt-sub">{fmtAgo(o.lastActivity)}</span> : <span className="dt-muted">—</span> },
  ], [today]);

  return (
    <Page
      title="Entreprises"
      subtitle={SUBTITLE}
      status={error ? 'error' : orgs ? 'ready' : 'loading'}
      skeleton={{ variant: 'table-only', rows: 8 }}
      errorMessage={error}
      onRetry={load}
    >
      {orgs && overview && (
        <>
          <SummaryStrip items={[
            { label: 'Entreprises inscrites', value: overview.orgs, note: overview.orgsNew ? `+${overview.orgsNew} ce mois` : undefined },
            { label: 'Actives ce mois', value: overview.active, note: 'ont émis au moins une facture' },
            { label: 'Factures émises ce mois', value: overview.invoicesMonth.toLocaleString('fr-FR') },
            { label: 'Abonnements à échéance', value: overview.due, note: 'dans les 15 jours', tone: overview.due ? 'late' : 'good' },
            { label: 'Abonnements échus', value: overview.expired, note: overview.expired ? 'repassés en Solo' : 'aucun', tone: overview.expired ? 'late' : 'good' },
          ]} />
          <DataTable
            caption="Entreprises"
            rows={orgs}
            rowKey={o => o.id}
            rowLabel={o => o.name}
            noun={{ one: 'entreprise', many: 'entreprises' }}
            allLabel="Toutes"
            columns={columns}
            filters={FILTERS}
            search={SEARCH}
            onRowClick={o => navigate(`/admin/${o.id}`)}
            emptyMessage="Aucune entreprise ne correspond."
          />
        </>
      )}
    </Page>
  );
}
