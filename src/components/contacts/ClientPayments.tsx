// « Paiements · 6 derniers mois » in a client's record (lot 2): received this
// year, still to collect (with what is late), average days to pay against the
// terms, then one stacked bar per month (paid, waiting, late). Hovering or
// focusing a bar lists that month's invoices with their state; each bar is a
// button, so the chart is reachable from the keyboard and read out in full.
// The confirmation lines of « Encaisser » and « Relancer » show at the top.

import { useId, useState, type ReactNode } from 'react';
import { barLabel, millions, type ClientPaymentsData, type MonthBar } from '@/lib/client-payments';
import './client-payments.css';

const BAR_PX = 64;

export default function ClientPayments({ data, confirmations }: {
  data: ClientPaymentsData;
  /** ConfirmRow blocks of the actions just taken on this client. */
  confirmations?: ReactNode;
}) {
  const [active, setActive] = useState<number | null>(null);
  const tipId = useId();
  const max = Math.max(0, ...data.months.map(m => m.total));

  return (
    <section className="cr-section cp-block" aria-labelledby={`${tipId}-h`}>
      <h3 id={`${tipId}-h`}>Paiements · 6 derniers mois</h3>
      {confirmations && <div className="cp-confirms">{confirmations}</div>}

      <dl className="cp-figures">
        {data.figures.map(f => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd className={`cp-value${f.late ? ' late' : ''}`}>{f.value}</dd>
            <dd className={`cp-note${f.noteLate ? ' late' : ''}`} title={f.note}>
              {f.delta && <span className={`dt-strip-delta${f.delta.tone ? ` ${f.delta.tone}` : ''}`}>{f.delta.text}</span>}
              {f.delta && ' '}
              {f.note}
            </dd>
          </div>
        ))}
      </dl>

      <div className="cp-chart" onMouseLeave={() => setActive(null)}>
        <div className={`cp-bars${active !== null ? ' has-active' : ''}`}>
          {data.months.map((m, i) => (
            <div key={m.key} className={`cp-col${active === i ? ' active' : ''}`}>
              <button
                type="button"
                className="cp-bar"
                aria-label={barLabel(m)}
                aria-describedby={active === i ? tipId : undefined}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(a => (a === i ? null : a))}
                onKeyDown={e => { if (e.key === 'Escape') setActive(null); }}
              >
                <span className="cp-stack" style={{ height: max > 0 ? Math.max(m.total > 0 ? 3 : 0, Math.round((m.total / max) * BAR_PX)) : 0 }}>
                  {m.waiting > 0 && <span className="cp-seg waiting" style={{ flexGrow: m.waiting }} />}
                  {m.late > 0 && <span className="cp-seg late" style={{ flexGrow: m.late }} />}
                  {m.paid > 0 && <span className="cp-seg paid" style={{ flexGrow: m.paid }} />}
                </span>
              </button>
              <span className="cp-month" aria-hidden="true">{m.short}</span>
            </div>
          ))}
        </div>
        {active !== null && <MonthTip id={tipId} bar={data.months[active]} index={active} count={data.months.length} />}
      </div>

      <div className="cp-legend" aria-hidden="true">
        <span><i className="paid" />Payé</span>
        <span><i className="waiting" />En attente</span>
        <span><i className="late" />En retard</span>
      </div>
    </section>
  );
}

const MAX_LINES = 5;

/** The month's invoices beside its bar: to the right of the first half, to the left of the second. */
function MonthTip({ id, bar, index, count }: { id: string; bar: MonthBar; index: number; count: number }) {
  const left = index < count / 2;
  const style = left ? { left: `${((index + 1) / count) * 100}%` } : { right: `${((count - index) / count) * 100}%` };
  const shown = bar.invoices.slice(0, MAX_LINES);
  const rest = bar.invoices.length - shown.length;
  return (
    <div id={id} role="tooltip" className="cp-tip" style={style}>
      <b>{bar.long}{bar.total > 0 && ` · ${millions(bar.total)}`}</b>
      {bar.invoices.length === 0 && <span className="cp-tip-line">Aucune facture</span>}
      {shown.map(inv => (
        <span key={inv.id} className="cp-tip-line">
          {inv.ref} · {inv.amount} · <span className={`cp-tip-state ${inv.state}`}>{inv.text}</span>
        </span>
      ))}
      {rest > 0 && <span className="cp-tip-line">+ {rest} autre{rest > 1 ? 's' : ''}</span>}
    </div>
  );
}

