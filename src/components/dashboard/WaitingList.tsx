// « Ça vous attend » (lot 2): what waits for the user, most urgent first, at
// most 6 lines, each with its action. A reminder prepared here turns its line
// into the green confirmation in place (`confirm`).

import type { ReactNode } from 'react';
import Icon from '@/components/Icon';
import type { WaitItem, WaitKind } from '@/lib/dashboard-summary';
import './dashboard.css';

export const WAIT_MAX = 6;

const ACTION: Record<WaitKind, string> = { remind: 'Relancer', reconcile: 'Rapprocher', drafts: 'Ouvrir', quote: 'Facturer' };

export interface WaitingListProps {
  items: WaitItem[];
  /** Hides the actions that change data (Relancer, Facturer) for read-only roles. */
  writable: boolean;
  onAction: (item: WaitItem) => void;
  /** The item whose action is loading (a reminder being prepared). */
  busyKey?: string | null;
  /** The green line that replaces an item after its action, if any. */
  confirm: (item: WaitItem) => ReactNode;
  onSeeAll?: () => void;
}

export default function WaitingList({ items, writable, onAction, busyKey, confirm, onSeeAll }: WaitingListProps) {
  const shown = items.slice(0, WAIT_MAX);
  return (
    <section className="db-card db-wait" aria-labelledby="db-wait-title">
      <div className="db-wait-head">
        <h2 id="db-wait-title" className="db-wait-title">
          Ça vous attend
          {items.length > 0 && <span className="db-count" aria-label={`${items.length} à traiter`}>{items.length}</span>}
        </h2>
        {onSeeAll && items.length > 0 && <button type="button" className="dt-linkcell" onClick={onSeeAll}>Tout voir</button>}
      </div>
      {shown.length === 0 ? (
        <p className="db-wait-empty"><Icon name="circle-check-filled" size={15} ariaHidden /> Rien ne vous attend.</p>
      ) : (
        <ul className="db-wait-list">
          {shown.map(it => {
            const done = confirm(it);
            if (done) return <li key={it.key} className="db-wait-done">{done}</li>;
            const action = ACTION[it.kind];
            const canAct = writable || it.kind === 'drafts' || it.kind === 'reconcile';
            const busy = busyKey === it.key;
            return (
              <li key={it.key} className="db-wait-row">
                <span className={`db-tag ${it.kind}`}>{it.tag}</span>
                <span className="db-wait-text">
                  <b title={it.title}>{it.title}</b>
                  <span title={it.sub}>{it.sub}</span>
                </span>
                {canAct ? (
                  <button type="button" className="btn btn-sm" onClick={() => onAction(it)} disabled={busy} aria-busy={busy || undefined}
                    aria-label={`${action} · ${it.title}`}>
                    {busy ? '…' : action}
                  </button>
                ) : <span />}
              </li>
            );
          })}
        </ul>
      )}
      <p className="db-wait-foot">Trié par urgence.</p>
    </section>
  );
}
