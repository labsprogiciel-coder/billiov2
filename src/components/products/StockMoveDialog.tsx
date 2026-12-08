// « Entrée de marchandise » and « Corriger le stock » as a dialog over the Stock list (lot 3),
// built like the payment dialog (PaymentDialog): the product and its stock in the sub-title,
// the fields in a two-column grid, a live line with the stock after, « Annuler » then the main
// button. The page saves the movement and shows the green line with « Annuler » in the row.
// Products followed by serial number keep the side panel (a list of numbers).

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Icon from '@/components/Icon';
import { useApp } from '@/context/AppContext';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import { MOVEMENTS_LIMIT, fetchProductMovements, fetchStockLevels, type NewMovement } from '@/lib/api/stock';
import { stockState, type StockMovement } from '@/lib/stock';
import {
  DIALOG_REASONS, STATE_SHORT, correctionFrom, pastSuppliers, qtyText, qtyWithUnit, readQty, unitFor, type CorrectionInput,
} from '@/lib/stock-table';
import { todayISO } from '@/lib/invoice-status';
import type { Product } from '@/lib/schemas';
import '@/components/payment-dialog.css';
import './StockMoveDialog.css';

export type StockMoveKind = 'receipt' | 'correction';

interface Props {
  product: Product;
  kind: StockMoveKind;
  /** In stock as the page last read it (shown until the product's own movements are read) */
  pageQty: number;
  /** Saves the movement; `before` is the stock it starts from. A rejection shows in the dialog. */
  onSubmit: (movement: NewMovement, before: number) => Promise<void>;
  onClose: () => void;
}

export default function StockMoveDialog({ product, kind, pageQty, onSubmit, onClose }: Props) {
  const { orgId } = useApp();
  const titleId = useId();
  const id = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The stock now, as the sum of the product's movements (a correction is a difference with it)
  const [fresh, setFresh] = useState<{ qty: number; moves: StockMovement[] } | 'error' | null>(null);
  useEffect(() => {
    if (!orgId) return;
    let live = true;
    fetchProductMovements(orgId, product.id)
      .then(async moves => {
        const qty = moves.length < MOVEMENTS_LIMIT
          ? moves.reduce((s, m) => s + m.qty, 0)
          : (await fetchStockLevels(orgId))[product.id]?.qty ?? 0;
        if (live) setFresh({ qty, moves });
      })
      .catch(err => { console.error('[fetchProductMovements]', err); if (live) setFresh('error'); });
    return () => { live = false; };
  }, [orgId, product.id]);
  const sure = fresh !== null && fresh !== 'error';
  const current = sure ? fresh.qty : pageQty;
  const suppliers = sure ? pastSuppliers(fresh.moves) : [];

  // Receipt
  const [received, setReceived] = useState('');
  const [date, setDate] = useState(todayISO());
  const [supplier, setSupplier] = useState('');
  const [reference, setReference] = useState('');
  const receivedQty = readQty(received);
  // Correction
  const [input, setInput] = useState<CorrectionInput>('counted');
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState<string>(DIALOG_REASONS[0]);
  const [note, setNote] = useState('');
  const correction = typed.trim() === '' ? null : correctionFrom(input, typed, current);

  useDialogFocus(dialogRef, { onClose, disabled: busy, initial: '[data-stock-qty]' });

  const after = kind === 'receipt'
    ? (receivedQty > 0 ? current + receivedQty : null)
    : (correction && 'delta' in correction ? current + correction.delta : null);
  const state = after === null ? null : stockState(after, product.stockAlert);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    let movement: NewMovement;
    if (kind === 'receipt') {
      if (!(receivedQty > 0)) { setError('Indiquez la quantité reçue.'); return; }
      if (date > todayISO()) { setError('La date ne peut pas être dans le futur.'); return; }
      movement = { productId: product.id, kind: 'receipt', qty: receivedQty, movedAt: date, supplier, reference };
    } else {
      if (!sure) { setError('Le stock actuel n’a pas pu être lu : rechargez la page avant de corriger.'); return; }
      const c = correctionFrom(input, typed, current);
      if ('error' in c) { setError(c.error); return; }
      movement = { productId: product.id, kind: 'correction', qty: c.delta, reason, note };
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(movement, current);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Le mouvement n’a pas été enregistré. Réessayez.');
    } finally {
      setBusy(false);
    }
  };

  const close = () => { if (!busy) onClose(); };
  const set = (fn: (v: string) => void) => (v: string) => { fn(v); setError(null); };
  const unitSuffix = (n: number) => unitFor(product.unit, Number.isFinite(n) ? n : 2);

  return (
    <div className="inv-overlay" onClick={close}>
      <div
        ref={dialogRef}
        className="inv-modal pay-dialog stk-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={`${id}-sub`}
        onClick={e => e.stopPropagation()}
      >
        <form onSubmit={submit} noValidate>
          <div className="inv-modal-head">
            <div className="stk-dialog-headtext">
              <div className="inv-modal-title" id={titleId}>{kind === 'receipt' ? 'Entrée de marchandise' : 'Corriger le stock'}</div>
              <div className="pay-dialog-sub stk-dialog-sub" id={`${id}-sub`} title={product.name}>
                {product.name} · stock actuel{' '}
                <b className={current <= 0 ? 'stk-dialog-out' : undefined}>{qtyWithUnit(current, product.unit)}</b>
                {product.stockAlert !== undefined && <> · seuil {qtyText(product.stockAlert)}</>}
              </div>
            </div>
            <button type="button" className="pay-dialog-close" onClick={close} disabled={busy} aria-label="Fermer">
              <Icon name="x" size={16} ariaHidden />
            </button>
          </div>

          <div className="inv-modal-body">
            {kind === 'receipt' ? (
              <div className="pay-dialog-grid">
                <div className="form-group pay-dialog-field">
                  <label className="form-label" htmlFor={`${id}-qty`}>Quantité reçue</label>
                  <div className="input-affix">
                    <input id={`${id}-qty`} data-stock-qty type="text" inputMode="decimal" autoComplete="off" placeholder="0"
                      value={received} onChange={e => set(setReceived)(e.target.value)} />
                    <span className="suffix">{unitSuffix(receivedQty)}</span>
                  </div>
                </div>
                <div className="form-group pay-dialog-field">
                  <label className="form-label" htmlFor={`${id}-date`}>Date</label>
                  <input id={`${id}-date`} className="form-input" type="date" max={todayISO()} value={date} onChange={e => set(setDate)(e.target.value)} />
                </div>
                <div className="form-group pay-dialog-field">
                  <label className="form-label" htmlFor={`${id}-supplier`}>Fournisseur</label>
                  {/* Free text, with the suppliers of this product's past receipts to pick from */}
                  <input id={`${id}-supplier`} className="form-input" type="text" autoComplete="off" list={suppliers.length ? `${id}-suppliers` : undefined}
                    placeholder="Facultatif" value={supplier} onChange={e => set(setSupplier)(e.target.value)} />
                  {suppliers.length > 0 && <datalist id={`${id}-suppliers`}>{suppliers.map(s => <option key={s} value={s} />)}</datalist>}
                </div>
                <div className="form-group pay-dialog-field">
                  <label className="form-label" htmlFor={`${id}-ref`}>Bon de livraison</label>
                  <input id={`${id}-ref`} className="form-input" type="text" autoComplete="off" placeholder="ex. BL-0457"
                    value={reference} onChange={e => set(setReference)(e.target.value)} />
                </div>
              </div>
            ) : (
              <>
                <div className="stk-dialog-switch" role="radiogroup" aria-label="Saisir">
                  {([['counted', 'Stock compté'], ['delta', 'Écart (+ ou −)']] as const).map(([k, l]) => (
                    <button key={k} type="button" role="radio" aria-checked={input === k} className={input === k ? 'on' : undefined}
                      onClick={() => { setInput(k); setTyped(''); setError(null); }}>{l}</button>
                  ))}
                </div>
                <div className="pay-dialog-grid">
                  <div className="form-group pay-dialog-field">
                    <label className="form-label" htmlFor={`${id}-qty`}>{input === 'counted' ? 'Stock compté' : 'Écart'}</label>
                    <div className="input-affix">
                      <input id={`${id}-qty`} data-stock-qty type="text" inputMode={input === 'counted' ? 'decimal' : 'text'} autoComplete="off"
                        placeholder={input === 'counted' ? '0' : '−3'} value={typed} onChange={e => set(setTyped)(e.target.value)} />
                      <span className="suffix">{unitSuffix(readQty(typed))}</span>
                    </div>
                  </div>
                  <div className="form-group pay-dialog-field">
                    <label className="form-label" htmlFor={`${id}-reason`}>Motif</label>
                    <select id={`${id}-reason`} className="form-input" value={reason} onChange={e => set(setReason)(e.target.value)}>
                      {DIALOG_REASONS.map(r => <option key={r}>{r}</option>)}
                    </select>
                  </div>
                </div>
                <div className="form-group pay-dialog-field">
                  <label className="form-label" htmlFor={`${id}-note`}>Note</label>
                  <input id={`${id}-note`} className="form-input" type="text" autoComplete="off" placeholder="Facultatif"
                    value={note} onChange={e => set(setNote)(e.target.value)} />
                </div>
                {fresh === null && <p className="stk-dialog-wait">Lecture du stock actuel…</p>}
                {fresh === 'error' && <p className="pay-dialog-error" role="alert">Le stock actuel n’a pas pu être lu : rechargez la page avant de corriger.</p>}
              </>
            )}

            <p className="stk-dialog-after" role="status">
              {kind === 'receipt' ? 'Stock après l’entrée' : 'Stock après la correction'}{' '}:{' '}
              {after === null || state === null ? '—' : (
                <>
                  <b>{qtyWithUnit(after, product.unit)}</b>
                  {kind === 'correction' && correction && 'delta' in correction && <> · écart {correction.delta > 0 ? '+' : ''}{qtyText(correction.delta)}</>}
                  {' · '}état <b className={`stk-dialog-state ${state}`}>{STATE_SHORT[state]}</b>
                </>
              )}
            </p>

            {error && <p className="pay-dialog-error" role="alert">{error}</p>}
          </div>

          <div className="inv-modal-foot">
            <button type="button" className="btn" onClick={close} disabled={busy}>Annuler</button>
            <button type="submit" className="btn btn-primary" disabled={busy || (kind === 'correction' && !sure)} aria-busy={busy || undefined}>
              {busy ? 'Enregistrement…' : kind === 'receipt' ? 'Enregistrer l’entrée' : 'Enregistrer la correction'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
