// « Reçus en ligne » (PRO-189): payments confirmed by Paygate (shown to users as Billio: Paygate is internal), each once, with its invoice, Paygate's commission,
// what is paid out, and whether it settled the invoice or waits for a person (« À vérifier »).
// Lot 2: only what waits for a person shows; the matched ones fold under « Voir les N rapprochés ».
import { useEffect, useState } from 'react';
import Icon from '@/components/Icon';
import { useApp } from '@/context/AppContext';
import { fetchIncomingPayments, type IncomingPayment } from '@/lib/api/incoming-payments';
import { invoiceRef } from '@/lib/invoice-number';
import { fcfa } from '@/lib/payment-flow';
import { plural } from '@/lib/payments-page';
import { fmt, fmtDate } from '@/data';
import './payments.css';

const PAYOUT: Record<IncomingPayment['payoutStatus'], string> = { pending: 'Reversement en attente', paid: 'Reversé', none: '—' };

export default function IncomingPayments() {
  const { orgId, invoices } = useApp();
  const [rows, setRows] = useState<IncomingPayment[] | null>(null);
  const [showMatched, setShowMatched] = useState(false);

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    fetchIncomingPayments(orgId).then(r => { if (!cancelled) setRows(r); }).catch(err => { console.error('[fetchIncomingPayments]', err); if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [orgId]);

  if (!rows?.length) return null;
  const toCheck = rows.filter(r => r.status === 'to_check');
  const matched = rows.filter(r => r.status === 'matched');
  const shown = showMatched ? [...toCheck, ...matched] : toCheck;
  const ref = (id: string | null) => { if (!id) return '—'; const inv = invoices.find(i => i.id === id); return inv ? invoiceRef(inv) : id; };

  return (
    <section className="incoming pl-card" aria-labelledby="incoming-title">
      <div className="pl-card-head">
        <h2 id="incoming-title" className="pl-card-title">
          <Icon name="qrcode" size={16} ariaHidden />
          {toCheck.length ? 'Reçus en ligne · à vérifier' : 'Reçus en ligne'}
          <span className="pl-card-sub">
            {' · '}{toCheck.length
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
            <thead><tr><th>Reçu le</th><th>Facture</th><th className="num">Montant</th><th className="num">Commission</th><th className="num">Net</th><th>État</th><th>Reversement</th></tr></thead>
            <tbody>
              {shown.map(r => (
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
