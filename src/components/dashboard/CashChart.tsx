// Cash collected per month or quarter (PRO-164, lot 2): each bar next to the
// same months one year before (grey), the current one to the same date. A
// tooltip on hover or focus gives both figures; a centred legend names the two
// series; the same figures as a table for screen readers.

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { CashBar } from '@/lib/dashboard-periods';
import { money } from '@/lib/dashboard-summary';
import { fmt } from '@/data';
import './dashboard.css';

export interface CashChartProps {
  bars: CashBar[];
  caption: string;
  /** « au 07/12 »: how far the current bar goes. */
  asOf: string;
  legend: { current: string; previous: string };
}

export default function CashChart({ bars, caption, asOf, legend }: CashChartProps) {
  const [hover, setHover] = useState<string | null>(null);
  // One tab stop for the chart (the current bar first), arrows move between the bars
  const [stop, setStop] = useState<number | null>(null);
  const slots = useRef<(HTMLDivElement | null)[]>([]);
  const currentIdx = Math.max(0, bars.findIndex(b => b.current));
  const tabStop = stop !== null && stop < bars.length ? stop : currentIdx;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, i: number) => {
    if (e.key === 'Escape') { setHover(null); return; }
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? bars.length - 1 : null;
    if (to === null || to < 0 || to >= bars.length) return;
    e.preventDefault();
    setStop(to);
    slots.current[to]?.focus();
  };
  const tableId = useId();
  const max = Math.max(1, ...bars.flatMap(b => [b.amount, b.previous]));
  const empty = bars.every(b => b.amount === 0 && b.previous === 0);
  const h = (v: number) => `${Math.max((v / max) * 100, v > 0 ? 1.5 : 0)}%`;

  return (
    <figure className="dbc" aria-describedby={tableId}>
      <div className="dbc-plot">
        {bars.map((b, i) => {
          const at = b.current ? ` (${asOf})` : '';
          const label = `${b.label}${at} : ${fmt(b.amount)} F CFA · ${b.previousLabel}${at} : ${fmt(b.previous)} F CFA`;
          const edge = i >= bars.length - 2 ? ' end' : i < 1 ? ' start' : '';
          return (
            <div
              key={b.key}
              ref={el => { slots.current[i] = el; }}
              className={`dbc-slot${hover === b.key ? ' on' : ''}`}
              role="img"
              tabIndex={i === tabStop ? 0 : -1}
              aria-label={label}
              onKeyDown={e => onKeyDown(e, i)}
              onMouseEnter={() => setHover(b.key)}
              onMouseLeave={() => setHover(k => (k === b.key ? null : k))}
              onFocus={() => { setHover(b.key); setStop(i); }}
              onBlur={() => setHover(k => (k === b.key ? null : k))}
            >
              <div className="dbc-bar prev" style={{ height: h(b.previous) }} />
              <div className={`dbc-bar${b.current ? ' current' : ''}`} style={{ height: h(b.amount) }} />
              {hover === b.key && (
                <div className={`dbc-tip${edge}`} role="tooltip">
                  <span><b>{b.label.split(' ')[0]} · {money(b.amount)}</b>{at}</span>
                  <span className="dbc-tip-prev">{b.previousLabel} · {money(b.previous)}{at}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="dbc-axis" aria-hidden="true">
        {bars.map(b => <span key={b.key} className={b.current ? 'current' : undefined}>{b.label}</span>)}
      </div>
      <div className="dbc-legend" aria-hidden="true">
        <span><i className="dbc-key" />{legend.current}</span>
        <span><i className="dbc-key prev" />{legend.previous}</span>
      </div>
      {empty && <p className="dbc-empty">Aucun encaissement sur la période.</p>}
      <table id={tableId} className="sr-only">
        <caption>{caption}</caption>
        <thead><tr><th scope="col">Période</th><th scope="col">Encaissé (F CFA)</th><th scope="col">Un an avant (F CFA)</th></tr></thead>
        <tbody>{bars.map(b => <tr key={b.key}><th scope="row">{b.label}{b.current ? ` (${asOf})` : ''}</th><td>{fmt(b.amount)}</td><td>{fmt(b.previous)}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}
