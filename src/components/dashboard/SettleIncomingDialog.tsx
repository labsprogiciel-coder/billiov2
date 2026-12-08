// « Rapprocher » a payment received online whose invoice is unknown, or no longer fits: the user picks the open
// invoice it settles. Nothing is chosen for them (no automatic suggestion); invoices with less left to pay than
// the payment can't be picked. Only issued invoices still open are listed, never drafts: nothing is numbered here.

import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import Icon from '@/components/Icon';
import { fmt } from '@/data';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import '@/components/payment-dialog.css';
import './dashboard.css';

export interface SettleCandidate {
  id: string;
  /** Number shown to people (FAC-…) */
  ref: string;
  clientName: string;
  /** What is left to pay, in F CFA */
  balance: number;
}

interface Props {
  amount: number;
  /** When it was received: « reçu le 06/12 » */
  receivedAt: string;
  invoices: SettleCandidate[];
  /** Settles it; a rejection is shown in the dialog, which stays open */
  onSubmit: (invoiceId: string) => Promise<void>;
  onClose: () => void;
}

const NBSP = ' ';
const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export default function SettleIncomingDialog({ amount, receivedAt, invoices, onSubmit, onClose }: Props) {
  const titleId = useId();
  const listId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useDialogFocus(dialogRef, { onClose, disabled: busy, initial: '[data-settle-search]' });

  const shown = useMemo(() => {
    const q = norm(query.trim());
    return q ? invoices.filter(i => norm(`${i.ref} ${i.clientName}`).includes(q)) : invoices;
  }, [invoices, query]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!picked) { setError('Choisissez la facture que ce paiement règle.'); return; }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(picked);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Le rapprochement a échoué. Réessayez.');
    } finally {
      setBusy(false);
    }
  };

  const close = () => { if (!busy) onClose(); };
  const title = `Rapprocher ${fmt(amount)}${NBSP}F reçu le ${dayMonth(receivedAt)}`;

  return (
    <div className="inv-overlay" onClick={close}>
      <div
        ref={dialogRef}
        className="inv-modal pay-dialog settle-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={e => e.stopPropagation()}
      >
        <form onSubmit={submit} noValidate>
          <div className="inv-modal-head">
            <div>
              <div className="inv-modal-title" id={titleId}>{title}</div>
              <div className="pay-dialog-sub">Choisissez la facture ouverte que ce paiement règle.</div>
            </div>
            <button type="button" className="pay-dialog-close" onClick={close} disabled={busy} aria-label="Fermer">
              <Icon name="x" size={16} ariaHidden />
            </button>
          </div>

          <div className="inv-modal-body">
            <input
              data-settle-search
              type="search"
              className="form-input"
              placeholder="Rechercher une facture ou un client"
              aria-label="Rechercher une facture ou un client"
              aria-controls={listId}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            {shown.length === 0 ? (
              <p className="settle-empty">{invoices.length ? 'Aucune facture ouverte ne correspond.' : 'Aucune facture ouverte.'}</p>
            ) : (
              <div className="settle-list" id={listId} role="radiogroup" aria-label="Facture ouverte">
                {shown.map(i => {
                  const tooSmall = i.balance < amount;
                  return (
                    <label key={i.id} className={`settle-option${picked === i.id ? ' is-picked' : ''}${tooSmall ? ' is-disabled' : ''}`}
                      title={tooSmall ? 'Montant supérieur au reste dû' : undefined}>
                      <input type="radio" name={listId} value={i.id} checked={picked === i.id} disabled={tooSmall || busy}
                        onChange={() => { setPicked(i.id); setError(null); }} />
                      <b className="settle-ref">{i.ref}</b>
                      <span className="settle-client" title={i.clientName}>{i.clientName}</span>
                      <span className="settle-balance">reste {fmt(i.balance)}{NBSP}F</span>
                    </label>
                  );
                })}
              </div>
            )}
            {error && <p className="form-error" role="alert">{error}</p>}
          </div>

          <div className="inv-modal-foot">
            <button type="button" className="btn" onClick={close} disabled={busy}>Annuler</button>
            <button type="submit" className="btn btn-primary" disabled={busy || !picked} aria-busy={busy || undefined}>
              {busy ? 'Rapprochement…' : 'Rapprocher'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
