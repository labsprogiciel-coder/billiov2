// The chips and the search above the Coffre's table (board « Coffre »): Tous, À vérifier (n),
// Non rattachés (n), the types, Corbeille (n), Rechercher…. The counters are the filters.

import Icon from '@/components/Icon';
import type { FilterChip, VaultFilter } from '@/lib/vault-table';

interface VaultToolbarProps {
  chips: FilterChip[];
  filter: VaultFilter;
  onFilter: (f: VaultFilter) => void;
  query: string;
  onQuery: (q: string) => void;
}

export default function VaultToolbar({ chips, filter, onFilter, query, onQuery }: VaultToolbarProps) {
  return (
    <div className="dt-toolbar vault-toolbar">
      <div className="dt-filters" role="group" aria-label="Filtrer les documents">
        {chips.map(c => (
          <button key={c.key} type="button" className={`dt-chip${c.key === 'trash' ? ' vault-chip-trash' : ''}`} aria-pressed={filter === c.key} onClick={() => onFilter(c.key)}>
            {c.label}{c.count !== undefined && <> <span className="dt-chip-ct">({c.count})</span></>}
          </button>
        ))}
      </div>
      <div className="dt-toolbar-end">
        <label className="dt-search">
          <Icon name="search" size={14} ariaHidden />
          <span className="sr-only">Rechercher un document, un fournisseur, un numéro</span>
          <input type="search" value={query} placeholder="Rechercher…" onChange={e => onQuery(e.target.value)} />
        </label>
      </div>
    </div>
  );
}
