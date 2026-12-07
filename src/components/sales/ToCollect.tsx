// « À encaisser » at the top of Paiements (lot 2): the open invoices, late
// first, 5 rows then « Voir les N autres ». Each row has its icon buttons on
// hover or focus: « Encaisser » (the shared payment dialog) and, when late,
// « Relancer » (the shared reminder dialog). After either, the row turns into
// the green line with « Annuler » (or « Fermer ») in place.

import { useState } from 'react';
import IconBar, { IconButton } from '@/components/IconBar';
import type { PaymentFlow } from '@/lib/use-payment-flow';
import { useReminderFlow } from '@/lib/use-reminder-flow';
import { collectSub, collectSummary, collectWhen, type CollectItem } from '@/lib/payments-page';
import { invoiceRef } from '@/lib/invoice-number';
import { fmt, fmtDate } from '@/data';
import './payments.css';

const COLLECT_ROWS = 5;

interface Props {
  /** In order, with the rows whose green line shows kept in place */
  items: CollectItem[];
  /** What is still to encash (without those kept rows), for the header */
  open: CollectItem[];
  /** The page's payment flow (also used by « + Encaissement ») */
  pay: PaymentFlow;
  /** Opens the dialog for this invoice */
  onEncash: (it: CollectItem) => void;
  clientName: (code: string) => string;
  onOpen: (invoiceId: string) => void;
  writable: boolean;
}

export default function ToCollect({ items, open, pay, onEncash, clientName, onOpen, writable }: Props) {
  const remind = useReminderFlow();
  const [all, setAll] = useState(false);
  const confirming = (id: string) => !!(pay.confirmation(id) || remind.confirmation(id));
  // A row past the first five still shows while its green line does
  const shown = all ? items : items.filter((it, i) => i < COLLECT_ROWS || confirming(it.invoice.id));
  const rest = items.length - shown.length;

  return (
    <section className="pl-card tc" aria-labelledby="tc-title">
      <div className="pl-card-head">
        <h2 id="tc-title" className="pl-card-title">
          À encaisser<span className="pl-card-sub">· {collectSummary(open)}</span>
        </h2>
        {items.length > COLLECT_ROWS && (
          <button type="button" className="pl-more" aria-expanded={all} onClick={() => setAll(v => !v)}>
            {all ? 'Voir moins' : `Voir ${rest > 1 ? `les ${rest} autres` : 'l’autre'}`}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="tc-empty">Aucune facture en attente de paiement.</p>
      ) : (
        <table className="tc-table">
          <caption className="sr-only">Factures à encaisser</caption>
          <colgroup><col /><col className="tc-col-when" /><col className="tc-col-amount" /><col className="tc-col-actions" /></colgroup>
          <tbody>
            {shown.map(it => {
              const id = it.invoice.id;
              if (pay.confirmation(id)) return pay.renderConfirm(id, { colSpan: 4 });
              if (remind.confirmation(id)) return remind.renderConfirm(id, { colSpan: 4 });
              const ref = invoiceRef(it.invoice);
              return (
                <tr key={id}>
                  <td className="tc-main">
                    <span className="tc-line">
                      <button type="button" className="tc-ref" onClick={() => onOpen(id)} aria-label={`Ouvrir la facture ${ref}`}>{ref}</button>
                      {' · '}{clientName(it.invoice.client)}
                    </span>
                    <span className="tc-sub">{collectSub(it)}</span>
                  </td>
                  <td className={`tc-when${it.late ? ' late' : ''}`}>{collectWhen(it, fmtDate)}</td>
                  <td className="tc-amount"><b>{fmt(it.balance)}</b></td>
                  <td className="tc-actions">
                    {writable && (
                      <IconBar label={`Actions pour ${ref}`} className="tc-ib">
                        <IconButton icon="cash" label="Encaisser" onClick={() => onEncash(it)} />
                        {it.late && (
                          <IconButton
                            icon="bell" label="Relancer" onClick={() => remind.open(id)}
                            disabled={remind.preparing !== null} hint={remind.preparing === id ? 'Préparation…' : 'Patientez'}
                          />
                        )}
                      </IconBar>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {remind.dialog}
    </section>
  );
}
