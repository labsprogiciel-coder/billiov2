// The three small cards under the hero (lot 2): a figure, its pill (change or
// count) and one grey line saying what it is measured on.

import type { FigureCard } from '@/lib/dashboard-summary';
import './dashboard.css';

export default function FigureCards({ cards }: { cards: FigureCard[] }) {
  return (
    <dl className="db-figs">
      {cards.map(c => (
        <div key={c.label} className="db-card db-fig">
          <dt>{c.label}</dt>
          <dd className="db-fig-value"><b>{c.value}</b>{c.unit && <small>{c.unit}</small>}</dd>
          <dd className="db-fig-pill">{c.pill && <span className={`dt-strip-delta${c.pill.tone ? ` ${c.pill.tone}` : ''}`}>{c.pill.text}</span>}</dd>
          <dd className="db-fig-note" title={c.note}>{c.note}</dd>
        </div>
      ))}
    </dl>
  );
}
