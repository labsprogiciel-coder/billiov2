// « Rattacher à… ▾ » in the « Rattaché à » cell of a document linked to nothing (board « Coffre »).
// A simple search, decided with the user: nothing is suggested before something is typed. It finds a
// client, one of our invoices or an accounting entry; each result says what it is (client, facture,
// écriture), with its amount and date. ↑ ↓ move, Entrée picks, Échap closes.
// The list floats over the page (position: fixed), since the table's box clips what overflows it.

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { linkTargetSub, searchLinkTargets, type LinkTarget } from '@/lib/vault-link-search';

interface VaultLinkPickerProps {
  /** The document's name, for screen readers. */
  docLabel: string;
  targets: LinkTarget[];
  /** The entries are read when the list first opens: said while they load. */
  entriesLoading?: boolean;
  onOpen?: () => void;
  /** Links the document; true when done (the list then closes). */
  onPick: (target: LinkTarget) => Promise<boolean>;
}

const WIDTH = 280;

export default function VaultLinkPicker({ docLabel, targets, entriesLoading, onOpen, onPick }: VaultLinkPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const results = useMemo(() => searchLinkTargets(targets, query), [targets, query]);

  const place = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8));
    setPos({ top: r.bottom + 4, left });
  };
  useLayoutEffect(() => { if (open) place(); }, [open]);

  const close = (focusButton = true) => {
    setOpen(false);
    setQuery('');
    setActive(0);
    if (focusButton) btnRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (!popRef.current?.contains(t) && !btnRef.current?.contains(t)) close(false);
    };
    const onMove = () => place();
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open]);

  const pick = async (t: LinkTarget | undefined) => {
    if (!t || busy) return;
    setBusy(true);
    const ok = await onPick(t);
    setBusy(false);
    if (ok) close(false);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void pick(results[active]); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!results.length) return;
      setActive(i => (e.key === 'ArrowDown' ? (i + 1) % results.length : (i - 1 + results.length) % results.length));
    }
  };

  const optionId = (i: number) => `${listId}-o${i}`;

  return (
    <span className="vault-pick">
      <button
        ref={btnRef} type="button" className="vault-pick-btn" aria-haspopup="dialog" aria-expanded={open}
        aria-label={`Rattacher ${docLabel} à un client, une facture ou une écriture`}
        onClick={() => { if (open) close(); else { setOpen(true); onOpen?.(); } }}
      >
        <span>Rattacher à…</span><span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          ref={popRef} className="vault-pick-pop" role="dialog" aria-label={`Rattacher ${docLabel}`}
          style={pos ? { top: pos.top, left: pos.left, width: WIDTH } : { visibility: 'hidden' }}
        >
          <input
            className="vault-pick-input" autoFocus type="text" role="combobox"
            aria-label="Rechercher un client, une facture ou une écriture" aria-expanded={results.length > 0}
            aria-controls={listId} aria-autocomplete="list"
            aria-activedescendant={results.length ? optionId(active) : undefined}
            placeholder="Client, facture, écriture…" value={query} disabled={busy}
            onChange={e => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKey}
          />
          <ul id={listId} role="listbox" className="vault-pick-list" aria-label="Résultats">
            {results.map((t, i) => (
              <li
                key={`${t.link.key}:${t.link.id}`} id={optionId(i)} role="option" aria-selected={i === active}
                className={`vault-pick-opt${i === active ? ' active' : ''}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={e => e.preventDefault()}
                onClick={() => { void pick(t); }}
              >
                <b className="vault-pick-title">{t.title}</b>
                <span className="vault-pick-sub">{linkTargetSub(t)}</span>
              </li>
            ))}
          </ul>
          {!query.trim() && <p className="vault-pick-hint">Tapez un nom, un numéro de facture ou d’écriture.</p>}
          {query.trim() && !results.length && <p className="vault-pick-hint">Aucun client, aucune facture ni écriture ne correspond.</p>}
          {entriesLoading && <p className="vault-pick-hint">Chargement des écritures…</p>}
          {busy && <p className="vault-pick-hint" role="status">Rattachement…</p>}
        </div>
      )}
    </span>
  );
}
