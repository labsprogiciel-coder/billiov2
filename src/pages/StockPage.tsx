// Stock (PRO-247): what is left of each tracked good, its movements, and the two ways to change
// it by hand: a goods receipt and a correction after a count.
//
// Lot 3, « à réapprovisionner d’abord »: the strip says how many products are under their
// threshold (out of how many), the ruptures (and those sold this week), the stock's value. Rows
// are grouped: « À réapprovisionner » (ruptures, then the emptiest), then « En stock » in
// alphabetical order. Each row says what sold over 30 days and how many days of sales are left.
// Hovering or focusing a row shows its icon buttons: Entrée and Corriger open a dialog over the
// list; once saved, the row turns into a green line with « Annuler » for 8 s (which writes the
// inverse movement, « Annulation »), then moves to its new group. Mouvements opens the side panel.
// Products followed by serial number keep the panel for entries (a list of numbers).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Icon from '@/components/Icon';
import Page from '@/components/Page';
import ConfirmRow from '@/components/ConfirmRow';
import IconBar, { IconButton } from '@/components/IconBar';
import DataTable, { SummaryStrip, type Column, type RowGroup, type StatusFilter } from '@/components/DataTable';
import CatalogueTabs from '@/components/products/CatalogueTabs';
import StockPanel, { type StockPanelMode } from '@/components/products/StockPanel';
import StockMoveDialog, { type StockMoveKind } from '@/components/products/StockMoveDialog';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { useStockLevels } from '@/lib/use-stock';
import { addStockMovement, fetchRecentSales, stockError, type NewMovement } from '@/lib/api/stock';
import { STOCK_CSV_HEADER, STOCK_STATE_LABEL, isSerialTracked, isTracked, stockCsvRows, stockQty, stockState, type StockLevel, type StockLevels, type StockMovement } from '@/lib/stock';
import {
  MOVE_SHORT, agoLine, daysLine, moveConfirmSub, moveConfirmText, qtyText, qtyWithUnit, soldLine, stockGroupOf,
  stockGroupSummary, stockRowOrder, stockStripFigures, stockStripItems, undoMovement, type StockGroup,
} from '@/lib/stock-table';
import { invoiceRef } from '@/lib/invoice-number';
import { csvBlob } from '@/lib/csv';
import { downloadBlob } from '@/lib/download';
import { todayISO } from '@/lib/invoice-status';
import type { Product } from '@/lib/schemas';
import './StockPage.css';

const SUBTITLE = 'Ce qui reste en magasin';

/** A receipt or a correction just saved: its green line, and the row's level before it. */
interface StockConfirm {
  key: number;
  productId: string;
  text: string;
  sub: string;
  movement: StockMovement;
  /** What the row showed before: it stays in its group while the line shows */
  held: StockLevel | undefined;
}

export default function StockPage() {
  const { orgId, products, invoices, loading, showToast } = useApp();
  const { writable } = usePermissions();
  const tracked = useMemo(() => products.filter(isTracked), [products]);
  const { levels, failed, reload } = useStockLevels();
  // `seq` tells one opening of the panel from the next, also of the same product: a save that ends
  // after its panel was closed must not act on the panel opened since
  const [open, setOpen] = useState<{ id: string; mode: StockPanelMode; unit?: string; seq: number } | null>(null);
  const openSeq = useRef(0);
  const openPanel = (id: string, mode: StockPanelMode, unit?: string) => setOpen({ id, mode, unit, seq: ++openSeq.current });
  // From the search box: /stock?produit=…&unite=… opens that unit's history
  const [params, setParams] = useSearchParams();
  const wantProduct = params.get('produit'), wantUnit = params.get('unite');
  useEffect(() => {
    if (!wantProduct) return;
    setOpen({ id: wantProduct, mode: 'history', unit: wantUnit ?? undefined, seq: ++openSeq.current });
    setParams({}, { replace: true });
  }, [wantProduct, wantUnit, setParams]);

  // The pace of sales (30 days) and the last sale of each product, read once
  const [sales, setSales] = useState<{ sold: Map<string, number>; lastSaleAt: Map<string, string> } | null>(null);
  const [salesFailed, setSalesFailed] = useState(false);
  useEffect(() => {
    if (!orgId || tracked.length === 0) return;
    let live = true;
    fetchRecentSales(orgId)
      .then(s => { if (live) { setSales(s); setSalesFailed(false); } })
      .catch(err => { console.error('[fetchRecentSales]', err); if (live) setSalesFailed(true); });
    return () => { live = false; };
  }, [orgId, tracked.length]);

  // Entrée / Corriger in a dialog, and the green lines of what was saved
  const [dialog, setDialog] = useState<{ productId: string; kind: StockMoveKind } | null>(null);
  const [confirms, setConfirms] = useState<StockConfirm[]>([]);
  const confirmSeq = useRef(0);
  const confirmOf = (productId: string) => confirms.find(c => c.productId === productId);
  const drop = useCallback((key: number) => setConfirms(prev => prev.filter(c => c.key !== key)), []);

  const stock = useMemo(() => levels ?? {}, [levels]);
  // While a green line shows, its row keeps the level it had: the strip, the chips and the groups
  // count what the table shows, and all move together when the line goes
  const shown = useMemo<StockLevels>(() => {
    if (confirms.length === 0) return stock;
    const out: StockLevels = { ...stock };
    for (const c of confirms) {
      if (c.held) out[c.productId] = c.held; else delete out[c.productId];
    }
    return out;
  }, [stock, confirms]);

  const rows = useMemo(() => stockRowOrder(tracked, shown), [tracked, shown]);
  const strip = useMemo(
    () => stockStripItems(stockStripFigures(tracked, shown, sales?.lastSaleAt ?? null), !!sales),
    [tracked, shown, sales],
  );
  const filters = useMemo<StatusFilter<Product>[]>(() => [
    { key: 'out', label: 'Rupture', match: p => stockState(stockQty(shown, p.id), p.stockAlert) === 'out' },
    { key: 'low', label: 'Sous le seuil', match: p => stockState(stockQty(shown, p.id), p.stockAlert) === 'low' },
    { key: 'ok', label: 'En stock', match: p => stockState(stockQty(shown, p.id), p.stockAlert) === 'ok' },
  ], [shown]);
  const groups = useMemo<RowGroup<Product>[]>(() => ([
    { key: 'restock', label: 'À réapprovisionner' },
    { key: 'ok', label: 'En stock' },
  ] as { key: StockGroup; label: string }[]).map(g => ({
    ...g,
    match: (p: Product) => stockGroupOf(stockQty(shown, p.id), p.stockAlert) === g.key,
    summary: (rs: Product[]) => stockGroupSummary(g.key, rs, shown),
  })), [shown]);
  const search = useMemo(() => ({ placeholder: 'Rechercher…', text: (p: Product) => `${p.sku} ${p.name}` }), []);

  const saveMove = async (product: Product, movement: NewMovement, before: number) => {
    let saved: StockMovement;
    try {
      saved = await addStockMovement(orgId, movement);
    } catch (err) {
      console.error('[addStockMovement]', err);
      throw new Error(stockError(err) ?? 'Le mouvement n’a pas été enregistré. Réessayez.');
    }
    const kind = movement.kind === 'receipt' ? 'receipt' : 'correction';
    const after = before + saved.qty;
    const key = ++confirmSeq.current;
    const confirm: StockConfirm = {
      key, productId: product.id, movement: saved,
      text: moveConfirmText(kind, saved.qty, product.unit, product.name, before),
      sub: moveConfirmSub(before, after, product.stockAlert),
      held: levels?.[product.id],
    };
    // One line per row: a newer action replaces the older line (its movement stays recorded)
    setConfirms(prev => [...prev.filter(c => c.productId !== product.id), confirm]);
    setDialog(null);
    reload();
  };

  const undo = async (c: StockConfirm) => {
    try {
      await addStockMovement(orgId, undoMovement(c.movement));
    } catch (err) {
      console.error('[addStockMovement] undo', err);
      throw new Error(stockError(err) ?? 'Réessayez.');
    }
    drop(c.key);
    reload();
  };

  // Also while the stock is read: until then a quantity would show as 0, and be exported as 0
  if (loading || (!levels && !failed && tracked.length > 0)) return <PageSkeleton title="Stock" subtitle={SUBTITLE} variant="table-only" rows={6} />;

  const sold30 = (p: Product) => (sales ? sales.sold.get(p.id) ?? 0 : undefined);

  const lastMove = (l?: StockLevel) => {
    if (!l?.lastKind || !l.lastAt) return null;
    const inv = l.lastInvoiceId ? invoices.find(i => i.id === l.lastInvoiceId) : undefined;
    const doc = l.lastInvoiceId ? (inv ? invoiceRef(inv) : l.lastInvoiceId) : l.lastCreditNoteId;
    return { main: `${MOVE_SHORT[l.lastKind]}${doc ? ` · ${doc}` : ''}`, sub: agoLine(l.lastAt) };
  };

  const entree = (p: Product) => (isSerialTracked(p) ? openPanel(p.id, 'receipt') : setDialog({ productId: p.id, kind: 'receipt' }));
  const corriger = (p: Product) => (isSerialTracked(p) ? openPanel(p.id, 'units') : setDialog({ productId: p.id, kind: 'correction' }));

  const rowBar = (p: Product) => (
    <IconBar label={`Actions pour ${p.name}`} className="stk-ib">
      {writable && <IconButton icon="box-plus" label="Entrée de marchandise" onClick={() => entree(p)} />}
      {writable && <IconButton icon="pencil" label="Corriger le stock" onClick={() => corriger(p)} />}
      <IconButton icon="history" label="Mouvements" onClick={() => openPanel(p.id, 'history')} />
    </IconBar>
  );

  // The green line covers the row (see StockPage.css): its cells stay under it, hidden, so the
  // columns keep their widths
  const cover = (cell: (p: Product) => ReactNode) => (p: Product) => (confirmOf(p.id)
    ? <span className="stk-covered" aria-hidden="true">{cell(p)}</span>
    : cell(p));
  const clip = (text: string, className = 'stk-cell') => <span className={className} title={text}>{text}</span>;

  const columns: Column<Product>[] = [
    {
      key: 'sku', header: 'Code', width: '110px',
      cell: p => {
        const c = confirmOf(p.id);
        if (c) {
          return (
            <>
              <span className="stk-confirm-space" aria-hidden="true" />
              <div className="stk-confirm">
                <ConfirmRow key={c.key} text={c.text} sub={c.sub} onUndo={() => undo(c)} onExpire={() => drop(c.key)} />
              </div>
            </>
          );
        }
        return p.sku !== '—' ? <b className="dt-ref">{p.sku}</b> : <span className="dt-muted">—</span>;
      },
    },
    {
      key: 'name', header: 'Produit',
      cell: cover(p => (
        <span className="stk-two">
          {clip(p.name, 'stk-cell stk-name')}
          {sales ? clip(soldLine(sold30(p), p.unit), 'stk-cell dt-sub') : salesFailed ? <span className="dt-sub">—</span> : null}
        </span>
      )),
    },
    {
      key: 'qty', header: 'En stock', width: '170px',
      cell: cover(p => {
        const qty = stockQty(shown, p.id);
        const state = stockState(qty, p.stockAlert);
        return (
          <span className="stk-two">
            <b className={`stk-qty ${state}`} title={STOCK_STATE_LABEL[state]}>
              {qtyWithUnit(qty, p.unit)}
              {state !== 'ok' && <span className="sr-only"> · {STOCK_STATE_LABEL[state]}</span>}
            </b>
            {sales && clip(daysLine(qty, sold30(p)), 'stk-cell dt-sub')}
          </span>
        );
      }),
    },
    { key: 'alert', header: 'Seuil', width: '80px', cell: cover(p => p.stockAlert !== undefined ? <span className="stk-num">{qtyText(p.stockAlert)}</span> : <span className="dt-muted">—</span>) },
    {
      key: 'last', header: 'Dernier mouvement', width: '300px',
      cell: cover(p => {
        const m = lastMove(shown[p.id]);
        return (
          <span className="stk-last">
            {m ? <span className="stk-two">{clip(m.main, 'stk-cell')}{m.sub && <span className="stk-cell dt-sub">{m.sub}</span>}</span> : <span className="dt-muted">—</span>}
            {rowBar(p)}
          </span>
        );
      }),
    },
  ];

  const exportStock = () => {
    if (tracked.length === 0) { showToast('Aucun produit suivi à exporter.', true); return; }
    if (!levels || failed) { showToast('Le stock n’est pas à jour : réessayez avant d’exporter.', true); return; }
    downloadBlob(csvBlob(STOCK_CSV_HEADER, stockCsvRows(products, stock)), `stock-${todayISO()}.csv`);
  };

  const openProduct = open ? tracked.find(p => p.id === open.id) : undefined;
  const close = () => setOpen(null);
  const dialogProduct = dialog ? tracked.find(p => p.id === dialog.productId) : undefined;

  return (
    <>
      <Page
        title="Stock"
        subtitle={SUBTITLE}
        actions={<button className="btn" onClick={exportStock}><Icon name="download" ariaHidden /> Exporter</button>}
      >
        <CatalogueTabs />
        {failed && !levels ? (
          <p className="stk-empty" role="alert">Le stock n’a pas pu être chargé. <button type="button" className="dt-linkcell" onClick={reload}>Réessayer</button></p>
        ) : tracked.length === 0 ? (
          <div className="stk-empty">
            <p><b>Aucun produit n’est suivi en stock.</b></p>
            <p>Ouvrez un produit du <Link to="/products">catalogue</Link>, cochez «&nbsp;Suivre le stock&nbsp;» et indiquez le stock de départ. Billio compte ensuite les ventes pour vous.</p>
          </div>
        ) : (
          <>
            {failed && (
              <p className="iv-stock-alert stk-stale" role="alert">
                Le stock n’a pas pu être actualisé : les quantités affichées peuvent être anciennes.{' '}
                <button type="button" className="dt-linkcell" onClick={reload}>Réessayer</button>
              </p>
            )}
            <SummaryStrip items={strip} />
            <DataTable
              caption="Stock"
              rows={rows}
              rowKey={p => p.id}
              rowLabel={p => p.name}
              noun={{ one: 'produit', many: 'produits' }}
              allLabel="Tous"
              columns={columns}
              filters={filters}
              groups={groups}
              search={search}
              onRowClick={p => { if (!confirmOf(p.id)) openPanel(p.id, 'history'); }}
              emptyMessage="Aucun produit ne correspond."
            />
            <p className="stk-foot">Chaque facture émise sort ses quantités du stock. Seuls les biens suivis apparaissent ici&nbsp;; les services n’ont pas de stock.</p>
          </>
        )}
      </Page>

      {dialog && dialogProduct && (
        <StockMoveDialog
          key={`${dialog.productId}:${dialog.kind}`}
          product={dialogProduct}
          kind={dialog.kind}
          pageQty={stockQty(stock, dialogProduct.id)}
          onSubmit={(m, before) => saveMove(dialogProduct, m, before)}
          onClose={() => setDialog(null)}
        />
      )}

      <div className={`scrim${openProduct ? ' open' : ''}`} onClick={close} />
      <div className={`new-inv-panel${openProduct ? ' open' : ''}`} role="dialog" aria-label="Stock du produit" aria-modal="true">
        {openProduct && open && (
          <StockPanel
            key={`${openProduct.id}:${open.seq}`}
            product={openProduct}
            qty={stockQty(stock, openProduct.id)}
            mode={open.mode}
            writable={writable}
            unit={open.unit}
            onUnit={unit => setOpen(cur => cur && cur.seq === open.seq ? { ...cur, mode: 'history', unit: unit ?? undefined } : cur)}
            onMode={mode => setOpen(cur => cur && cur.seq === open.seq ? { ...cur, mode, unit: undefined } : cur)}
            onClose={close}
            onSaved={reload}
          />
        )}
      </div>
    </>
  );
}
