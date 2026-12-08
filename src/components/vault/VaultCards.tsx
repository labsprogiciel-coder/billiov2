// The Coffre's figures (board « Coffre », lot 4): À vérifier, Non rattachés, Ajoutés ce mois, each with its
// grey « sur quoi » line, and the change against last month on the last one. The first two are filters:
// a click shows those documents (again: all of them), as their chips do.

import type { VaultCard, VaultFilter } from '@/lib/vault-table';

interface VaultCardsProps {
  cards: VaultCard[];
  filter: VaultFilter;
  onFilter: (f: VaultFilter) => void;
}

export default function VaultCards({ cards, filter, onFilter }: VaultCardsProps) {
  return (
    <div className="vault-cards">
      {cards.map(c => {
        const body = (
          <>
            <span className="vault-card-label">{c.label}</span>
            <span className="vault-card-value"><b>{c.value}</b><small>{c.unit}</small></span>
            {c.delta && <span className="vault-card-delta"><span className={`dt-strip-delta${c.delta.tone ? ` ${c.delta.tone}` : ''}`}>{c.delta.text}</span></span>}
            <span className="vault-card-note" title={c.note}>{c.note}</span>
          </>
        );
        if (!c.filter) return <div key={c.key} className="vault-card">{body}</div>;
        const on = filter === c.filter;
        return (
          <button
            key={c.key} type="button" className="vault-card vault-card-btn" aria-pressed={on}
            title={on ? 'Voir tous les documents' : `Voir les documents ${c.label.toLowerCase()}`}
            onClick={() => onFilter(on ? 'all' : c.filter!)}
          >
            {body}
          </button>
        );
      })}
    </div>
  );
}
