// Stock (PRO-247): what is left of each tracked good, its movements, and the two ways to change
// it by hand: a goods receipt and a correction after a count.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Icon from '@/components/Icon';
import Page from '@/components/Page';
import DataTable, { SummaryStrip, type Column, type StatusFilter } from '@/components/DataTable';
import CatalogueTabs from '@/components/products/CatalogueTabs';
import StockPanel, { type StockPanelMode } from '@/components/products/StockPanel';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { useStockLevels } from '@/lib/use-stock';
import { STOCK_CSV_HEADER, STOCK_KIND_LABEL, STOCK_STATE_LABEL, fmtQty, isTracked, stockCsvRows, stockFigures, stockQty, stockState, type StockLevel, type StockState } from '@/lib/stock';
import { invoiceRef } from '@/lib/invoice-number';
import { csvBlob } from '@/lib/csv';
import { downloadBlob } from '@/lib/download';
import { todayISO } from '@/lib/invoice-status';
import { fmtDate } from '@/data';
import type { Product } from '@/lib/schemas';

const STATE_CLASS: Record<StockState, string> = { ok: 'paid', low: 'partial', out: 'late' };
const SUBTITLE = 'Ce qui reste en magasin. Chaque facture émise sort ses quantités du stock.';

export default function StockPage() {
  const { products, invoices, loading, showToast } = useApp();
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

  const stock = useMemo(() => levels ?? {}, [levels]);
  const figures = useMemo(() => stockFigures(products, stock), [products, stock]);
  const stateOf = (p: Product) => stockState(stockQty(stock, p.id), p.stockAlert);

  const filters = useMemo<StatusFilter<Product>[]>(() => [
    { key: 'low', label: 'Stock bas', match: p => stockState(stockQty(stock, p.id), p.stockAlert) === 'low' },
    { key: 'out', label: 'Rupture', match: p => stockState(stockQty(stock, p.id), p.stockAlert) === 'out' },
  ], [stock]);
  const search = useMemo(() => ({ placeholder: 'Code ou nom…', text: (p: Product) => `${p.sku} ${p.name}` }), []);

  // Also while the stock is read: until then a quantity would show as 0, and be exported as 0
  if (loading || (!levels && !failed && tracked.length > 0)) return <PageSkeleton title="Stock" subtitle={SUBTITLE} variant="table-only" rows={6} />;

  const last = (l?: StockLevel) => {
    if (!l?.lastKind || !l.lastAt) return <span className="dt-muted">—</span>;
    const inv = l.lastInvoiceId ? invoices.find(i => i.id === l.lastInvoiceId) : undefined;
    const doc = l.lastInvoiceId ? (inv ? invoiceRef(inv) : l.lastInvoiceId) : l.lastCreditNoteId;
    return <span className="dt-sub">{STOCK_KIND_LABEL[l.lastKind]}{doc ? ` · ${doc}` : ''} · {fmtDate(l.lastAt.slice(0, 10))}</span>;
  };

  const columns: Column<Product>[] = [
    { key: 'sku', header: 'Code', width: '110px', cell: p => p.sku !== '—' ? <span className="dt-ref">{p.sku}</span> : <span className="dt-muted">—</span> },
    { key: 'name', header: 'Produit', cell: p => <span className="dt-clip">{p.name}</span> },
    { key: 'qty', header: 'En stock', align: 'right', cell: p => <><b className={stockQty(stock, p.id) < 0 ? 'dt-late' : undefined}>{fmtQty(stockQty(stock, p.id))}</b> <span className="dt-muted">{p.unit}</span></> },
    { key: 'alert', header: 'Seuil', align: 'right', width: '80px', cell: p => p.stockAlert !== undefined ? fmtQty(p.stockAlert) : <span className="dt-muted">—</span> },
    { key: 'state', header: 'État', width: '110px', cell: p => <span className={`dt-status ${STATE_CLASS[stateOf(p)]}`}>{STOCK_STATE_LABEL[stateOf(p)]}</span> },
    { key: 'last', header: 'Dernier mouvement', cell: p => last(stock[p.id]) },
  ];

  const exportStock = () => {
    if (tracked.length === 0) { showToast('Aucun produit suivi à exporter.', true); return; }
    if (!levels || failed) { showToast('Le stock n’est pas à jour : réessayez avant d’exporter.', true); return; }
    downloadBlob(csvBlob(STOCK_CSV_HEADER, stockCsvRows(products, stock)), `stock-${todayISO()}.csv`);
  };

  const openProduct = open ? tracked.find(p => p.id === open.id) : undefined;
  const close = () => setOpen(null);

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
            <p>Ouvrez un produit du <Link to="/products">catalogue</Link>, cochez « Suivre le stock » et indiquez le stock de départ. Billio compte ensuite les ventes pour vous.</p>
          </div>
        ) : (
          <>
            {failed && (
              <p className="iv-stock-alert stk-stale" role="alert">
                Le stock n’a pas pu être actualisé : les quantités affichées peuvent être anciennes.{' '}
                <button type="button" className="dt-linkcell" onClick={reload}>Réessayer</button>
              </p>
            )}
            <SummaryStrip items={[
              { label: 'Produits suivis', value: figures.tracked },
              { label: 'Sous le seuil', value: figures.low, note: figures.low ? 'à réapprovisionner' : 'aucun', tone: figures.low ? 'late' : 'good' },
              { label: 'En rupture', value: figures.out, note: figures.out ? 'stock à zéro ou négatif' : 'aucun', tone: figures.out ? 'late' : 'good' },
            ]} />
            <DataTable
              caption="Stock"
              rows={tracked}
              rowKey={p => p.id}
              rowLabel={p => p.name}
              noun={{ one: 'produit', many: 'produits' }}
              allLabel="Tous"
              columns={columns}
              filters={filters}
              search={search}
              onRowClick={p => openPanel(p.id, 'history')}
              rowActions={writable ? () => [
                { label: 'Entrée de marchandise', icon: 'plus', onSelect: p => openPanel(p.id, 'receipt') },
                { label: 'Corriger le stock', icon: 'edit', onSelect: p => openPanel(p.id, p.trackSerials ? 'units' : 'correction') },
              ] : undefined}
              emptyMessage="Aucun produit ne correspond."
            />
            <p className="stk-foot">Seuls les biens dont le stock est suivi apparaissent ici. Les services n’ont pas de stock.</p>
          </>
        )}
      </Page>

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
