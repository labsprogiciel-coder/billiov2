// « Reçus en ligne » (PRO-189): payments confirmed by Paygate (shown to users as Billio: Paygate is internal), each once, with its invoice, Paygate's commission,
// what is paid out, and whether it settled the invoice or waits for a person (« À vérifier »).
// Lot 2: only what waits for a person shows; the matched ones fold under « Voir les N rapprochés ».
// Each row « À vérifier » that can be settled has « Rapprocher » (icon button on hover or focus): the same dialog
// as the dashboard (useIncomingSettleFlow, the user picks the invoice), then the green line with « Annuler » in
// place of the row. This is where the dashboard sends the user past 3 payments to check. Not offered for a
// mismatch (Paygate settled nothing), to read-only roles, nor for a row tied to a colleague's invoice.
import { useCallback, useEffect, useState } from 'react';
import Icon from '@/components/Icon';
import IconBar, { IconButton } from '@/components/IconBar';
import { useApp } from '@/context/AppContext';
import { fetchIncomingPayments, type IncomingPayment } from '@/lib/api/incoming-payments';
import { useCreditNotes } from '@/lib/use-credit-notes';
import { useIncomingSettleFlow } from '@/lib/use-incoming-settle-flow';
import { usePermissions } from '@/lib/use-permissions';
import { isSettleable } from '@/lib/online-payments';
import { invoiceRef } from '@/lib/invoice-number';
import { fcfa } from '@/lib/payment-flow';
import { plural } from '@/lib/payments-page';
import { fmt, fmtDate } from '@/data';
import './payments.css';

const PAYOUT: Record<IncomingPayment['payoutStatus'], string> = { pending: 'Reversement en attente', paid: 'Reversé', none: '—' };
const COLUMNS = 8;

export default function IncomingPayments() {
  const { orgId, invoices } = useApp();
  const { writable } = usePermissions();
  const creditNotes = useCreditNotes();
  const [rows, setRows] = useState<IncomingPayment[] | null>(null);
  const [showMatched, setShowMatched] = useState(false);
  const [reloads, setReloads] = useState(0);
  const reload = useCallback(() => setReloads(n => n + 1), []);
  // A payment settled here keeps its row (as its green line) until the line goes; then it is matched
  const settle = useIncomingSettleFlow({
    creditNotes,
    onExpire: c => setRows(prev => prev && prev.map(r => r.id === c.incomingId ? { ...r, status: 'matched', invoiceId: c.invoiceId, paymentId: c.paymentId, detail: null } : r)),
    // Refused as out of date (someone else settled it, it is gone): read the rows again
    onStale: reload,
  });

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    fetchIncomingPayments(orgId).then(r => { if (!cancelled) setRows(r); }).catch(err => { console.error('[fetchIncomingPayments]', err); if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [orgId, reloads]);

  if (!rows?.length) return null;
  const toCheck = rows.filter(r => r.status === 'to_check');
  const matched = rows.filter(r => r.status === 'matched');
  const shown = showMatched ? [...toCheck, ...matched] : toCheck;
  const ref = (id: string | null) => { if (!id) return '—'; const inv = invoices.find(i => i.id === id); return inv ? invoiceRef(inv) : id; };
  // Tied to an invoice this user can't see (a colleague's): theirs to settle, the database refuses it here
  const canSettle = (r: IncomingPayment) => writable && isSettleable(r) && (!r.invoiceId || invoices.some(i => i.id === r.invoiceId));

  return (
    <section className="incoming pl-card" aria-labelledby="incoming-title">
      <div className="pl-card-head">
        <h2 id="incoming-title" className="pl-card-title">
          <Icon name="qrcode" size={16} ariaHidden />
          {toCheck.length ? 'Reçus en ligne · à vérifier' : 'Reçus en ligne'}
          <span className="pl-card-sub">
            {'· '}{toCheck.length
              ? `${plural(toCheck.length, 'paiement', 'paiements')} · ${fcfa(toCheck.reduce((s, r) => s + r.amount, 0))}`
              : 'rien à vérifier'}
          </span>
        </h2>
        {matched.length > 0 && (
          <button type="button" className="pl-more" aria-expanded={showMatched} onClick={() => setShowMatched(v => !v)}>
            {showMatched ? 'Masquer les rapprochés' : `Voir ${matched.length > 1 ? `les ${matched.length} rapprochés` : 'le rapproché'}`}
          </button>
        )}
      </div>
      {shown.length > 0 && (
        <div className="table-wrap">
          <table className="incoming-table">
            <thead><tr><th>Reçu le</th><th>Facture</th><th className="num">Montant</th><th className="num">Commission</th><th className="num">Net</th><th>État</th><th>Reversement</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {shown.map(r => settle.renderConfirm(r.id, { colSpan: COLUMNS }) ?? (
                <tr key={r.id}>
                  <td className="pl-nowrap">{fmtDate(r.receivedAt.slice(0, 10))}<div className="incoming-ref" title="Identifiant de la transaction">{r.externalRef}</div></td>
                  <td className="pl-nowrap">{ref(r.invoiceId)}</td>
                  <td className="num">{fmt(r.amount)}</td>
                  <td className="num">{r.commission ? fmt(r.commission) : '—'}</td>
                  <td className="num">{fmt(r.net)}</td>
                  <td>{r.status === 'matched'
                    ? <span className="op-badge op-ok">Rapproché{r.paymentId ? ` · ${r.paymentId}` : ''}</span>
                    : <span className="op-badge op-wait" title={r.detail ?? undefined}>À vérifier</span>}
                    {r.status === 'to_check' && r.detail && <div className="incoming-detail pl-ellipsis" title={r.detail}>{r.detail}</div>}</td>
                  <td className="pl-nowrap">{PAYOUT[r.payoutStatus]}</td>
                  <td className="incoming-actions">
                    {r.status === 'to_check' && canSettle(r) && (
                      <IconBar label={`Actions pour le paiement ${r.externalRef}`} className="incoming-ib">
                        <IconButton icon="circle-check" label="Rapprocher" onClick={() => settle.open(r)} />
                      </IconBar>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {settle.dialog}
    </section>
  );
}
