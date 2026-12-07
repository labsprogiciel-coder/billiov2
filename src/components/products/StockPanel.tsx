// The side panel of the Stock page (PRO-247): a product's movements, a goods receipt, a
// correction after a count. The stock itself is never typed: it changes by a movement.

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '@/components/Icon';
import { useApp } from '@/context/AppContext';
import { MOVEMENTS_LIMIT, addStockMovement, addUnits, fetchProductMovements, fetchStockLevels, fetchUnitHistory, fetchUnits, stockError } from '@/lib/api/stock';
import { CORRECTION_REASONS, STOCK_KIND_LABEL, correctionDelta, fmtDelta, fmtQty, isSerialTracked, parseSerials, runningStock, type StockMovement, type StockUnit } from '@/lib/stock';
import { invoiceRef } from '@/lib/invoice-number';
import { unitFor } from '@/lib/stock-table';
import { todayISO } from '@/lib/invoice-status';
import { fmtDateLong } from '@/data';
import type { Product } from '@/lib/schemas';

/** 'units' is for a product followed by serial number, in place of 'correction' */
export type StockPanelMode = 'history' | 'receipt' | 'correction' | 'units';

const num = (s: string): number => s.trim() === '' ? NaN : Number(s.replace(',', '.'));

export default function StockPanel({ product, qty: pageQty, unit, onUnit, mode, writable, onMode, onClose, onSaved }: {
  product: Product;
  /** In stock as the page last read it */
  qty: number;
  /** One unit's history instead of the product's (a product followed by serial number) */
  unit?: string;
  onUnit: (serial: string | null) => void;
  mode: StockPanelMode;
  writable: boolean;
  onMode: (m: StockPanelMode) => void;
  onClose: () => void;
  /** A movement was recorded: the page reads the stock again */
  onSaved: () => void;
}) {
  const { orgId, invoices, clientsMap, showToast } = useApp();
  const [movements, setMovements] = useState<StockMovement[] | 'error' | null>(null);
  // The unit looked at: its own movements, read whole (the product's list may be cut)
  const [freshQty, setFreshQty] = useState<number | null>(null);
  const [unitMoves, setUnitMoves] = useState<StockMovement[] | 'error' | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);

  const [received, setReceived] = useState('');
  const [date, setDate] = useState(todayISO());
  const [supplier, setSupplier] = useState('');
  const [reference, setReference] = useState('');
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState<string>(CORRECTION_REASONS[0]);
  const [note, setNote] = useState('');
  // A product followed by serial number: its units come in and go out one by one
  const bySerial = isSerialTracked(product);
  const label = product.serialLabel ?? 'N° de série';
  const [serialText, setSerialText] = useState('');
  const newSerials = parseSerials(serialText);
  const [units, setUnits] = useState<StockUnit[] | 'error' | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => {
    if (!orgId || !bySerial) return;
    let live = true;
    setUnits(null);
    fetchUnits(orgId, [product.id])
      .then(u => { if (live) setUnits(u); })
      .catch(err => { console.error('[fetchUnits]', err); if (live) setUnits('error'); });
    return () => { live = false; };
  }, [orgId, product.id, bySerial, tick]);

  async function saveUnits() {
    if (busy) return;
    if (newSerials.length === 0) { showToast(`Indiquez au moins un ${label === 'IMEI' ? 'IMEI' : 'numéro de série'}.`, true); return; }
    setBusy(true);
    try {
      await addUnits(orgId, product.id, newSerials, { movedAt: date, supplier, reference });
      showToast(`Entrée enregistrée : ${newSerials.length} ${newSerials.length > 1 ? 'unités' : 'unité'}`);
      setSerialText(''); setSupplier(''); setReference('');
      setTick(t => t + 1);
      onSaved();
      onMode('history');
    } catch (err) {
      console.error('[addUnits]', err);
      showToast(stockError(err) ?? 'L’entrée n’a pas pu être enregistrée. Réessayez.', true);
    } finally {
      setBusy(false);
    }
  }

  async function removeUnit(serial: string) {
    if (busy) return;
    setBusy(true);
    try {
      await addStockMovement(orgId, { productId: product.id, kind: 'correction', qty: -1, serial, reason, note });
      showToast(`Unité ${serial} retirée du stock`);
      setRemoving(null); setNote('');
      setTick(t => t + 1);
      onSaved();
    } catch (err) {
      console.error('[addStockMovement] unit', err);
      showToast(stockError(err) ?? 'L’unité n’a pas pu être retirée. Réessayez.', true);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!orgId) return;
    let live = true;
    setMovements(null);
    setFreshQty(null);
    fetchProductMovements(orgId, product.id)
      .then(async m => {
        // A history too long to add up: the stock is read again now, with the movements, so the
        // two describe the same moment (the page's own figure may be older)
        const fresh = m.length < MOVEMENTS_LIMIT ? null : (await fetchStockLevels(orgId))[product.id]?.qty ?? 0;
        if (live) { setMovements(m); setFreshQty(fresh); }
      })
      .catch(err => { console.error('[fetchProductMovements]', err); if (live) setMovements('error'); });
    return () => { live = false; };
  }, [orgId, product.id, tick]);

  // The stock shown here is the sum of the movements shown here, so the two always agree (the
  // page's own figure is read separately and may lag, or be stale after a failed refresh). Only a
  // history too long to be read whole falls back on the page's figure.
  const whole = Array.isArray(movements) && movements.length < MOVEMENTS_LIMIT;
  const qty = whole ? (movements as StockMovement[]).reduce((s, m) => s + m.qty, 0) : freshQty ?? pageQty;
  // A correction is a difference with the current stock: it needs a figure known to be current
  const sure = whole || (Array.isArray(movements) && freshQty !== null);
  useEffect(() => {
    if (!orgId || !unit) return;
    let live = true;
    setUnitMoves(null);
    fetchUnitHistory(orgId, product.id, unit)
      .then(m => { if (live) setUnitMoves(m); })
      .catch(err => { console.error('[fetchUnitHistory]', err); if (live) setUnitMoves('error'); });
    return () => { live = false; };
  }, [orgId, product.id, unit, tick]);
  const receivedQty = num(received);
  const delta = correctionDelta(qty, num(counted));

  async function save(kind: 'receipt' | 'correction') {
    if (busy) return;
    const amount = kind === 'receipt' ? receivedQty : delta;
    if (kind === 'receipt' && !(receivedQty > 0)) { showToast('Indiquez la quantité reçue.', true); return; }
    if (kind === 'correction' && !sure) { showToast('Le stock actuel n’a pas pu être lu : rechargez la page avant de corriger.', true); return; }
    if (kind === 'correction' && delta === null) { showToast('Indiquez le stock compté, différent du stock actuel.', true); return; }
    setBusy(true);
    try {
      await addStockMovement(orgId, kind === 'receipt'
        ? { productId: product.id, kind, qty: amount as number, movedAt: date, supplier, reference }
        : { productId: product.id, kind, qty: amount as number, reason, note });
      showToast(kind === 'receipt' ? `Entrée enregistrée : ${fmtDelta(amount as number)} ${product.unit}` : `Correction enregistrée : ${fmtDelta(amount as number)} ${product.unit}`);
      setReceived(''); setSupplier(''); setReference(''); setCounted(''); setNote('');
      setTick(t => t + 1);
      onSaved();
      onMode('history');
    } catch (err) {
      console.error('[addStockMovement]', err);
      showToast(stockError(err) ?? 'Le mouvement n’a pas pu être enregistré. Réessayez.', true);
    } finally {
      setBusy(false);
    }
  }

  const after = Array.isArray(movements) ? runningStock(movements, qty) : [];
  const docOf = (m: StockMovement) => {
    if (m.invoiceId) {
      const inv = invoices.find(i => i.id === m.invoiceId);
      return <Link to={`/invoices/${m.invoiceId}`}>{inv ? invoiceRef(inv) : m.invoiceId}</Link>;
    }
    if (m.creditNoteId) return <>avoir {m.creditNoteId}</>;
    return [m.supplier, m.reference, m.reason, m.note].filter(Boolean).join(' · ') || null;
  };
  const whatOf = (m: StockMovement) => {
    const doc = docOf(m);
    return <>{m.serial && !unit && <> · <button type="button" className="dt-linkcell stk-sn" onClick={() => onUnit(m.serial!)}>{m.serial}</button></>}{doc && <> · {doc}</>}</>;
  };

  return (
    <>
      <div className="panel-slide-head">
        <div>
          <div className="panel-slide-title">{product.name}</div>
          <div className="panel-slide-sub">{product.sku !== '—' ? `${product.sku} · ` : ''}<b className={qty <= 0 ? 'dt-late' : undefined}>{fmtQty(qty)}</b> {unitFor(product.unit, qty)} en stock{product.stockAlert !== undefined ? ` · seuil ${fmtQty(product.stockAlert)}` : ''}</div>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Fermer"><Icon name="x" size={15} ariaHidden /></button>
      </div>

      <div className="panel-body">
        {writable && (
          <div className="seg stk-seg" role="tablist" aria-label="Stock du produit">
            <button type="button" role="tab" aria-selected={mode === 'history'} className={`seg-opt${mode === 'history' ? ' active' : ''}`} onClick={() => onMode('history')}>Mouvements</button>
            <button type="button" role="tab" aria-selected={mode === 'receipt'} className={`seg-opt${mode === 'receipt' ? ' active' : ''}`} onClick={() => onMode('receipt')}>Entrée</button>
            {bySerial
              ? <button type="button" role="tab" aria-selected={mode === 'units'} className={`seg-opt${mode === 'units' ? ' active' : ''}`} onClick={() => onMode('units')}>Unités</button>
              : <button type="button" role="tab" aria-selected={mode === 'correction'} className={`seg-opt${mode === 'correction' ? ' active' : ''}`} onClick={() => onMode('correction')}>Correction</button>}
          </div>
        )}

        {mode === 'history' && unit && (() => {
          const last = Array.isArray(unitMoves) ? unitMoves[0] : undefined;
          const inStock = Array.isArray(unitMoves) && unitMoves.reduce((s, m) => s + m.qty, 0) > 0;
          const soldBy = last?.kind === 'sale' && last.invoiceId ? invoices.find(i => i.id === last.invoiceId) : undefined;
          return (
            <>
              <div className="stk-unit-head">
                <div><span className="stk-sn stk-unit-sn">{unit}</span> {Array.isArray(unitMoves) && unitMoves.length > 0 && <span className={`dt-status ${inStock ? 'paid' : 'wait'}`}>{inStock ? 'En stock' : last?.kind === 'sale' ? 'Vendu' : 'Sorti du stock'}</span>}</div>
                <button type="button" className="dt-linkcell" onClick={() => onUnit(null)}>Tous les mouvements</button>
              </div>
              {soldBy && (
                <dl className="iv-rows stk-unit-sale">
                  <div><dt>Vendu à</dt><dd>{clientsMap[soldBy.client]?.name ?? soldBy.client}</dd></div>
                  <div><dt>Facture</dt><dd><Link to={`/invoices/${soldBy.id}`}>{invoiceRef(soldBy)}</Link></dd></div>
                  <div><dt>Date de vente</dt><dd>{fmtDateLong(last!.createdAt.slice(0, 10))}</dd></div>
                </dl>
              )}
              {unitMoves === null ? <p className="dt-muted">Chargement…</p>
                : unitMoves === 'error' ? <p className="dt-muted">Le parcours de cette unité n’a pas pu être chargé. <button type="button" className="dt-linkcell" onClick={() => setTick(t => t + 1)}>Réessayer</button></p>
                : unitMoves.length === 0 ? <p className="dt-muted">Aucun mouvement pour ce numéro sur ce produit.</p>
                : (
                  <ol className="stk-moves">
                    {unitMoves.map(m => (
                      <li key={m.id}>
                        <span className={`stk-delta${m.qty < 0 ? ' out' : ''}`}>{fmtDelta(m.qty)}</span>
                        <div>
                          <div><b>{STOCK_KIND_LABEL[m.kind]}</b>{whatOf(m)}</div>
                          <small>{fmtDateLong(m.createdAt.slice(0, 10))}{m.byName ? ` · ${m.byName}` : ''}</small>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
            </>
          );
        })()}

        {mode === 'history' && !unit && (
          movements === null ? <p className="dt-muted">Chargement…</p>
          : movements === 'error' ? (
            <p className="dt-muted">Les mouvements n’ont pas pu être chargés. <button type="button" className="dt-linkcell" onClick={() => setTick(t => t + 1)}>Réessayer</button></p>
          )
          : movements.length === 0 ? <p className="dt-muted">Aucun mouvement pour ce produit. Enregistrez une entrée de marchandise ou une correction.</p>
          : (
            <ol className="stk-moves">
              {movements.map((m, i) => (
                <li key={m.id}>
                  <span className={`stk-delta${m.qty < 0 ? ' out' : ''}`}>{fmtDelta(m.qty)}</span>
                  <div>
                    <div><b>{STOCK_KIND_LABEL[m.kind]}</b>{whatOf(m)}</div>
                    <small>{fmtDateLong(m.createdAt.slice(0, 10))}{m.byName ? ` · ${m.byName}` : ''}</small>
                  </div>
                  <span className="stk-after">reste {fmtQty(after[i])}</span>
                </li>
              ))}
            </ol>
          )
        )}

        {mode === 'receipt' && writable && (
          <>
            <p className="stk-help">Une livraison reçue de votre fournisseur. Elle s’ajoute au stock.</p>
            {bySerial && (
              <div className="form-group">
                <label className="form-label" htmlFor="stk-serials">{label} des unités reçues · un par ligne</label>
                <textarea id="stk-serials" className="form-input stk-serials" rows={5} spellCheck={false} autoCapitalize="characters" placeholder={label === 'IMEI' ? '350123456789012' : '5CD3471K2M'}
                  value={serialText} onChange={e => setSerialText(e.target.value)} />
              </div>
            )}
            <div className="form-row">
              {!bySerial && (
              <div className="form-group">
                <label className="form-label" htmlFor="stk-received">Quantité reçue</label>
                <div className="input-affix">
                  <input id="stk-received" type="number" min={0} step="any" inputMode="decimal" value={received} onChange={e => setReceived(e.target.value)} />
                  <span className="suffix">{product.unit}</span>
                </div>
              </div>
              )}
              <div className="form-group">
                <label className="form-label" htmlFor="stk-date">Date</label>
                <input id="stk-date" type="date" className="form-input" value={date} max={todayISO()} onChange={e => setDate(e.target.value)} />
              </div>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="stk-supplier">Fournisseur · facultatif</label>
              <input id="stk-supplier" type="text" className="form-input" value={supplier} onChange={e => setSupplier(e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="stk-ref">Bon de livraison ou note · facultatif</label>
              <input id="stk-ref" type="text" className="form-input" value={reference} onChange={e => setReference(e.target.value)} />
            </div>
            {bySerial
              ? <p className="stk-result" role="status">{newSerials.length > 0 ? <><b>{newSerials.length}</b> {newSerials.length > 1 ? 'unités' : 'unité'} · stock après l’entrée : <b>{fmtQty(qty + newSerials.length)}</b></> : 'Aucun numéro saisi'}</p>
              : <p className="stk-result" role="status">Stock après l’entrée : {receivedQty > 0 ? <><b>{fmtQty(qty)} + {fmtQty(receivedQty)} = {fmtQty(qty + receivedQty)}</b> {product.unit}</> : '—'}</p>}
          </>
        )}

        {mode === 'units' && bySerial && (
          units === null ? <p className="dt-muted">Chargement…</p>
          : units === 'error' ? <p className="dt-muted">Les unités n’ont pas pu être chargées. <button type="button" className="dt-linkcell" onClick={() => setTick(t => t + 1)}>Réessayer</button></p>
          : units.length === 0 ? <p className="dt-muted">Aucune unité en stock. Enregistrez une entrée de marchandise.</p>
          : (
            <>
              <p className="stk-help">{units.length} {units.length > 1 ? 'unités' : 'unité'} en stock. Une unité perdue, volée ou cassée se retire ici, avec son motif.</p>
              <ul className="stk-units">
                {units.map(u => (
                  <li key={u.serial}>
                    <div className="stk-unit-row">
                      <button type="button" className="dt-linkcell stk-sn" onClick={() => onUnit(u.serial)}>{u.serial}</button>
                      {writable && removing !== u.serial && <button type="button" className="dt-linkcell" onClick={() => { setRemoving(u.serial); setNote(''); }}>Retirer</button>}
                    </div>
                    {removing === u.serial && (
                      <div className="stk-unit-remove">
                        <select className="form-input" aria-label="Motif" value={reason} onChange={e => setReason(e.target.value)}>
                          {CORRECTION_REASONS.filter(r => r !== 'Inventaire').map(r => <option key={r}>{r}</option>)}
                        </select>
                        <button type="button" className="btn" onClick={() => setRemoving(null)}>Annuler</button>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void removeUnit(u.serial)}>Retirer</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )
        )}

        {mode === 'correction' && writable && (
          <>
            <p className="stk-help">Après un comptage : indiquez ce qu’il y a vraiment en magasin. Billio enregistre l’écart, avec son motif.</p>
            {!sure && <p className="iv-stock-alert" role="alert">{movements === null ? 'Lecture du stock actuel…' : 'Le stock actuel n’a pas pu être lu. Rechargez la page avant de corriger.'}</p>}
            <div className="form-row">
              <div className="form-group">
                <span className="form-label">Stock dans Billio</span>
                <div className="stk-current">{fmtQty(qty)} {product.unit}</div>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="stk-counted">Stock compté</label>
                <div className="input-affix">
                  <input id="stk-counted" type="number" min={0} step="any" inputMode="decimal" value={counted} onChange={e => setCounted(e.target.value)} />
                  <span className="suffix">{product.unit}</span>
                </div>
              </div>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="stk-reason">Motif</label>
              <select id="stk-reason" className="form-input" value={reason} onChange={e => setReason(e.target.value)}>
                {CORRECTION_REASONS.map(r => <option key={r}>{r}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="stk-note">Note · facultatif</label>
              <input id="stk-note" type="text" className="form-input" value={note} onChange={e => setNote(e.target.value)} />
            </div>
            <p className="stk-result" role="status">Écart enregistré : {delta !== null ? <><b>{fmtDelta(delta)}</b> {product.unit}</> : '—'}</p>
          </>
        )}
      </div>

      {(mode === 'receipt' || mode === 'correction') && writable && (
        <div className="panel-footer">
          <button className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={() => onMode('history')}>Annuler</button>
          <button className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} disabled={busy || (mode === 'correction' && !sure)} onClick={() => void (bySerial ? saveUnits() : save(mode))}>
            <Icon name="check" ariaHidden /> {mode === 'receipt' ? 'Enregistrer l’entrée' : 'Enregistrer la correction'}
          </button>
        </div>
      )}
    </>
  );
}
