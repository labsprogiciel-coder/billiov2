// The client list of the ERP look (PRO-169): the shared dense table, next to
// the selected client's record (ClientRecordPanel), on ContactsPage.
//
// Lot 3, « les mauvais payeurs en haut, la carte au survol »: clients are
// grouped « En retard » (the most late first), « Avec solde », then « À jour »
// by name. Each name has its initials before it; hovering or focusing them
// shows the client's card (ClientHoverCard) with Relancer and Encaisser, which
// run the shared flows over the page. Once done, the client's row turns into
// the green line (« Annuler » for a payment) for 8 s, in the place it had,
// then moves to its new group.

import { useMemo, useState, type ReactNode } from 'react';
import DataTable, { type Column, type RowGroup, type StatusFilter } from '@/components/DataTable';
import { OwnerFilter, ReassignControl } from '@/components/owner/OwnerControls';
import ClientHoverCard from '@/components/contacts/ClientHoverCard';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { useTeam } from '@/lib/use-team';
import { useReassign } from '@/lib/use-reassign';
import { usePaymentFlow } from '@/lib/use-payment-flow';
import { useReminderFlow } from '@/lib/use-reminder-flow';
import { useCreditNotes } from '@/lib/use-credit-notes';
import { paymentDialogInvoice } from '@/lib/payment-flow';
import { termDays as toTermDays } from '@/lib/invoice-detail';
import { todayISO } from '@/lib/invoice-status';
import { clientTypeOf } from '@/lib/client-type';
import { ownerKey, ownerOptions, type InvoiceRow } from '@/lib/sales-tables';
import type { ClientRow } from '@/lib/client-table';
import {
  CLIENT_GROUPS, balanceNote, clientGroup, clientGroupSummary, clientsFooter, lateShareText, orderClients, yearDelta,
} from '@/lib/client-list';
import { fmt } from '@/data';
import StatusPill from '@/components/sales/StatusPill';
import { kybSummaryLabel, type KybSummary } from '@/lib/kyb';
import './ClientList.css';

export default function ClientList({ rows, invoices = [], year, selected, onSelect, kyb }: {
  rows: ClientRow[];
  /** The invoices with their balances (the page's invoiceRows): Encaisser offers the client's open ones. */
  invoices?: InvoiceRow[];
  /** Each client's KYB summary (PRO-176), by code. */
  kyb?: Map<string, KybSummary>;
  year: number;
  selected: string | null;
  onSelect: (code: string) => void;
}) {
  const { userId, userRole, payments, orgSettings } = useApp();
  const creditNotes = useCreditNotes();
  const today = todayISO();
  const terms = toTermDays(orgSettings?.paymentTerms);
  // Chips in the order of the groups
  const filters = useMemo<StatusFilter<ClientRow>[]>(() => [
    { key: 'late',    label: 'En retard',  match: c => c.late },
    { key: 'balance', label: 'Avec solde', match: c => c.balance > 0 },
    { key: 'lead',    label: 'Prospects',  match: c => c.status === 'lead' },
    ...(kyb ? [{ key: 'kyb', label: 'KYB incomplet', match: (c: ClientRow) => { const k = kyb.get(c.code); return !!k && k.required > 0 && !k.complete; } }] : []),
  ], [kyb]);
  const { managesOrg, writable } = usePermissions();
  const team = useTeam(managesOrg);
  const { reassign, busy } = useReassign();

  // « Encaisser » and « Relancer » from the card. While a payment's green line shows, the
  // client's row keeps the figures (and so the group) it had when « Encaisser » was clicked.
  const clientOf = useMemo(() => new Map(invoices.map(i => [i.id, i.client])), [invoices]);
  const [held, setHeld] = useState<Map<string, ClientRow>>(() => new Map());
  const release = (invoiceId: string) => setHeld(prev => {
    const code = clientOf.get(invoiceId);
    if (!code || !prev.has(code)) return prev;
    const next = new Map(prev); next.delete(code); return next;
  });
  const pay = usePaymentFlow({ sub: c => c.clientName, onExpire: c => release(c.invoiceId), onUndone: c => release(c.invoiceId) });
  const remind = useReminderFlow();
  const payLine = (code: string) => pay.confirmations.find(c => clientOf.get(c.invoiceId) === code);
  const remindLine = (code: string) => remind.confirmations.find(c => clientOf.get(c.invoiceId) === code);
  const confirming = (c: ClientRow) => !!(payLine(c.code) || remindLine(c.code));

  const encaisser = (c: ClientRow) => {
    const open = invoices
      .filter(i => i.client === c.code && (i.status === 'pending' || i.status === 'overdue') && i.balance > 0)
      .sort((a, b) => a.due.localeCompare(b.due))
      .map(i => paymentDialogInvoice(i, { payments, clientName: c.name, creditNotes }));
    if (open.length === 0) return;
    setHeld(prev => new Map(prev).set(c.code, c));
    if (open.length === 1) pay.open(open[0]); else pay.openPicker(open);
  };

  const [ownerFilter, setOwnerFilter] = useState('all');
  const ownerChoices = useMemo(() => ownerOptions(rows), [rows]);
  const { confirmations } = pay;
  const shown = useMemo(() => {
    const paying = new Set(confirmations.map(c => clientOf.get(c.invoiceId)));
    const list = rows.map(r => (paying.has(r.code) && held.get(r.code)) || r);
    return orderClients(ownerFilter === 'all' ? list : list.filter(r => ownerKey(r) === ownerFilter));
  }, [rows, ownerFilter, confirmations, held, clientOf]);
  const groups = useMemo<RowGroup<ClientRow>[]>(() => CLIENT_GROUPS.map(g => ({
    ...g, match: c => clientGroup(c) === g.key, summary: rs => clientGroupSummary(g.key, rs),
  })), []);
  // Members only see their own records (the database filters them): no « Toute l'équipe » switch or Responsable filter
  const onlyOwn = userRole === 'member';
  const mine = useMemo(() => ({
    label: 'Mes clients', isMine: (c: ClientRow) => c.ownerId === userId, defaultOn: userRole === 'member',
  }), [userId, userRole]);
  const search = useMemo(() => ({
    placeholder: 'Nom, IFU, ville ou contact…',
    text: (c: ClientRow) => `${c.name} ${c.ifu ?? ''} ${c.city} ${c.contact} ${c.code}`,
  }), []);

  // The green line covers the row: its cells stay under it, hidden, so the columns keep their widths
  const confirmCell = (c: ClientRow) => {
    const p = payLine(c.code), r = remindLine(c.code);
    return (
      <>
        <span className="cl-confirm-space" aria-hidden="true" />
        <div className="cl-confirm">{p ? pay.renderConfirm(p.invoiceId) : r ? remind.renderConfirm(r.invoiceId) : null}</div>
      </>
    );
  };
  const cover = (cell: (c: ClientRow) => ReactNode) => (c: ClientRow) => (confirming(c)
    ? <span className="cl-covered" aria-hidden="true">{cell(c)}</span>
    : cell(c));

  const columns: Column<ClientRow>[] = [
    {
      key: 'name', header: 'Client',
      cell: c => {
        if (confirming(c)) return confirmCell(c);
        const sub = c.ifu ? `IFU ${c.ifu}` : c.status === 'lead' ? 'Prospect' : 'Sans IFU';
        return (
          <span className="cl-name">
            <ClientHoverCard
              client={c} year={year} termDays={terms} today={today} selected={c.code === selected}
              actions={writable ? {
                onRemind: () => { if (c.oldestLate) remind.open(c.oldestLate.id); },
                remindBusy: remind.preparing !== null,
                onPay: () => encaisser(c),
              } : undefined}
            />
            <span className={`cl-cell${c.code === selected ? ' on' : ''}`}>
              <b title={c.name}>{c.name}</b>
              <small title={sub}>{sub}</small>
            </span>
          </span>
        );
      },
    },
    { key: 'type', header: 'Type', width: '64px', cell: cover(c => <span className="dt-tag" title={clientTypeOf(c)}>{clientTypeOf(c)}</span>) },
    { key: 'city', header: 'Ville', cell: cover(c => c.city !== '—' ? <span className="cl-nowrap" title={c.city}>{c.city}</span> : <span className="dt-muted">—</span>) },
    { key: 'owner', header: 'Responsable', cell: cover(c => c.ownerName ? <span className="cl-nowrap">{c.ownerName}</span> : <span className="dt-muted">—</span>) },
    {
      key: 'kyb', header: 'Dossier KYB', hidden: !kyb,
      cell: cover(c => {
        const k = kyb?.get(c.code);
        if (!k || k.required === 0) return <span className="dt-muted">—</span>;
        const tone = k.complete ? 'paid' : k.expired || k.missing ? 'late' : 'wait';
        return <span title={kybSummaryLabel(k)}><StatusPill label={k.complete ? 'Complet' : `${k.verified}/${k.required}`} tone={tone} /></span>;
      }),
    },
    {
      key: 'year', header: `Facturé ${year}`, align: 'right',
      cell: cover(c => {
        if (!c.invoicedYear) return <span className="dt-muted">—</span>;
        const d = yearDelta(c, year);
        // Nothing to compare with: say so, a figure is never bare
        if (!d) return (
          <span className="cl-two">
            <span>{fmt(c.invoicedYear)}</span>
            <span className="dt-sub" title={`Rien facturé à la même date en ${year - 1}`}>rien en {year - 1}</span>
          </span>
        );
        return (
          <span className="cl-two">
            <span>{fmt(c.invoicedYear)}</span>
            <span className={`dt-strip-delta${d.tone ? ` ${d.tone}` : ''}`}>{d.text}</span>
          </span>
        );
      }),
    },
    {
      key: 'balance', header: 'Solde dû', align: 'right',
      cell: cover(c => {
        const note = balanceNote(c);
        if (!note) return <span className="dt-muted">—</span>;
        return (
          <span className="cl-two">
            <b className={c.late ? 'dt-late' : undefined}>{fmt(c.balance)}</b>
            <span className={`dt-sub${note.late ? ' dt-late' : ''}`} title={note.text}>{note.text}</span>
          </span>
        );
      }),
    },
  ];

  const footer = (list: ClientRow[]) => {
    const f = clientsFooter(list);
    return <>Solde dû <b>{fmt(f.due)}&nbsp;F&nbsp;CFA</b>{f.late > 0 && <> · <span className="dt-late">{lateShareText(f)}</span></>}</>;
  };

  return (
    <>
      <DataTable
        caption="Clients"
        rows={shown}
        rowKey={c => c.code}
        rowLabel={c => c.name}
        noun={{ one: 'client', many: 'clients' }}
        allLabel="Tous"
        columns={columns}
        filters={filters}
        groups={groups}
        search={search}
        mine={onlyOwn ? undefined : mine}
        toolbarExtra={onlyOwn ? undefined : <OwnerFilter options={ownerChoices} value={ownerFilter} onChange={setOwnerFilter} />}
        onRowClick={c => { if (!confirming(c)) onSelect(c.code); }}
        selectable={managesOrg}
        bulkActions={(sel, clear) => (
          <ReassignControl
            team={team}
            busy={busy}
            onAssign={id => {
              const name = team.find(m => m.id === id)?.name ?? '';
              void reassign('clients', sel.map(c => c.code), id, name).then(ok => { if (ok) clear(); });
            }}
          />
        )}
        footerSummary={footer}
        emptyMessage={rows.length === 0 ? 'Aucun client pour le moment. Ajoutez votre premier client.' : 'Aucun client ne correspond.'}
      />
      {pay.dialog}
      {remind.dialog}
    </>
  );
}
