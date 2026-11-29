import { useState } from 'react';
import { usePermissions } from '@/lib/use-permissions';
import posthog from 'posthog-js';
import Icon from '@/components/Icon';
import ConfirmModal from '@/components/ConfirmModal';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { useApp } from '@/context/AppContext';
import { createProduct, updateProduct, removeProduct } from '@/lib/api/products';
import type { ProductType, Product } from '@/lib/schemas';
import Page from '@/components/Page';
import ProductTable from '@/components/products/ProductTable';
import { CATALOGUE_CSV_HEADER, catalogueCsvRows } from '@/lib/catalogue';
import { csvBlob } from '@/lib/csv';
import { downloadBlob } from '@/lib/download';
import { todayISO } from '@/lib/invoice-status';
import { Link } from 'react-router-dom';
import CatalogueTabs from '@/components/products/CatalogueTabs';
import { addStockMovement, mockSetTracked, stockError } from '@/lib/api/stock';
import { useStockLevels } from '@/lib/use-stock';
import { fmtQty } from '@/lib/stock';



// Units of services, then of goods (PRO-247)
const UNITS = ['heure', 'jour', 'projet', 'mois', 'an', 'article', 'licence', 'unité', 'pièce', 'sac', 'carton', 'kg', 'litre', 'mètre', 'barre', 'feuille'];

export default function ProductsPage() {
  const { writable, deletable } = usePermissions();
  const { showToast, products, setProducts, orgId, loading } = useApp();

  const [panelOpen, setPanelOpen]   = useState(false);
  const [editId,    setEditId]      = useState<string | null>(null);
  const [deleteProduct, setDeleteProduct] = useState<Product | null>(null);

  // New item form state
  const [fType,  setFType]  = useState<ProductType>('service');
  const [fName,  setFName]  = useState('');
  const [fSku,   setFSku]   = useState('');
  const [fDesc,  setFDesc]  = useState('');
  const [fPrice, setFPrice] = useState(50_000);
  const [fUnit,  setFUnit]  = useState('heure');
  const [fTax,   setFTax]   = useState(18);
  // Stock (PRO-247): goods only
  const [fTrack,   setFTrack]   = useState(false);
  const [fAlert,   setFAlert]   = useState('');
  const [fOpening, setFOpening] = useState('');
  const [fSerials, setFSerials] = useState(false);
  const [fSerialLabel, setFSerialLabel] = useState<'N° de série' | 'IMEI'>('N° de série');
  const { levels, reload: reloadStock } = useStockLevels(products.some(p => p.trackStock));

  const openPanel = () => {
    setEditId(null);
    setFType('service'); setFName(''); setFSku('');
    setFDesc(''); setFPrice(50_000); setFUnit('heure'); setFTax(18);
    setFTrack(false); setFAlert(''); setFOpening(''); setFSerials(false); setFSerialLabel('N° de série');
    setPanelOpen(true);
  };

  const openEdit = (p: Product) => {
    setEditId(p.id);
    setFType(p.type); setFName(p.name); setFSku(p.sku === '—' ? '' : p.sku);
    setFDesc(''); setFPrice(p.price); setFUnit(p.unit); setFTax(p.tax);
    setFTrack(p.trackStock === true); setFAlert(p.stockAlert !== undefined ? String(p.stockAlert) : ''); setFOpening('');
    setFSerials(p.trackSerials === true); setFSerialLabel(p.serialLabel ?? 'N° de série');
    setPanelOpen(true);
  };

  const handleDelete = (p: Product) => {
    setDeleteProduct(p);
  };

  const confirmDelete = async () => {
    if (!deleteProduct) return;
    const p = deleteProduct;
    setDeleteProduct(null);
    setProducts(prev => prev.filter(x => x.id !== p.id));
    try {
      await removeProduct(p.id);
      showToast(`"${p.name}" supprimé`);
    } catch (err) {
      console.error('[removeProduct] failed:', err);
      setProducts(prev => prev.some(x => x.id === p.id) ? prev : [p, ...prev]);
      showToast('Erreur lors de la suppression. Veuillez réessayer.', true);
    }
  };

  // The stock a product starts with, asked once: afterwards it only changes by a movement
  const hasMovements = (id: string | null) => !!id && !!levels && id in levels;
  /** False when the opening stock could not be saved (a warning is then already shown). */
  const saveOpening = async (productId: string, tracked: boolean, serials: boolean): Promise<boolean> => {
    mockSetTracked(productId, tracked, serials);
    // Units followed one by one come in by a goods receipt, each with its number
    if (serials) return true;
    const opening = Number(fOpening.replace(',', '.'));
    if (!tracked || hasMovements(productId) || !(opening > 0)) return true;
    try {
      await addStockMovement(orgId, { productId, kind: 'opening', qty: opening });
      reloadStock();
      return true;
    } catch (err) {
      console.error('[addStockMovement] opening failed:', err);
      showToast(stockError(err) ?? 'L’article est enregistré, mais pas son stock de départ. Saisissez-le depuis la page Stock.', true);
      return false;
    }
  };

  const submitItem = async () => {
    if (!fName.trim()) { showToast('Donnez un nom à cet article.', true); return; }
    const trackStock = fType === 'product' && fTrack;
    const alertNum = Number(fAlert.replace(',', '.'));
    const stockAlert = trackStock && fAlert.trim() !== '' && alertNum >= 0 ? alertNum : undefined;
    const trackSerials = trackStock && fSerials;
    if (editId) {
      const patch = { name: fName.trim(), sku: fSku.trim() || '—', type: fType, unit: fUnit, price: fPrice, tax: fTax, ico: fType === 'service' ? 'briefcase' : 'tag', color: fType === 'service' ? 'ico-blue' : 'ico-green', trackStock, stockAlert, trackSerials, serialLabel: fSerialLabel };
      const previous = products.find(p => p.id === editId);
      setProducts(prev => prev.map(p => p.id === editId ? { ...p, ...patch } : p));
      try {
        const change = await updateProduct(editId, patch);
        setProducts(prev => prev.map(p => p.id === editId ? { ...p, ...change } : p));
      } catch (err) {
        console.error('[updateProduct] failed:', err);
        if (previous) setProducts(prev => prev.map(p => p.id === editId ? previous : p));
        showToast(stockError(err) ?? 'Erreur lors de la mise à jour. Veuillez réessayer.', true);
        return;
      }
      const openingSaved = await saveOpening(editId, trackStock, trackSerials);
      setPanelOpen(false);
      setEditId(null);
      if (openingSaved) showToast(`"${patch.name}" mis à jour`);
    } else {
      const item: Product = {
        id:    crypto.randomUUID(),
        name:  fName.trim(),
        sku:   fSku.trim() || '—',
        type:  fType,
        unit:  fUnit,
        price: fPrice,
        tax:   fTax,
        used:  0,
        ico:   fType === 'service' ? 'briefcase' : 'tag',
        color: fType === 'service' ? 'ico-blue' : 'ico-green',
        trackStock, stockAlert, trackSerials, serialLabel: fSerialLabel,
      };
      setProducts(prev => [item, ...prev]);
      try {
        const stored = await createProduct(orgId, item);
        setProducts(prev => prev.map(p => p.id === item.id ? { ...p, updatedAt: stored.updatedAt, updatedByName: stored.updatedByName, createdById: stored.createdById } : p));
      } catch (err) {
        console.error('[createProduct] failed:', err);
        setProducts(prev => prev.filter(p => p.id !== item.id));
        showToast('Erreur lors de l\'enregistrement de l\'article. Veuillez réessayer.', true);
        return;
      }
      const openingSaved = await saveOpening(item.id, trackStock, trackSerials);
      posthog.capture('product_created', { type: fType, unit: fUnit, track_stock: trackStock });
      setPanelOpen(false);
      if (openingSaved) showToast(`"${item.name}" ajouté au catalogue`);
    }
  };

  // Waits until every hook above has run: returning earlier changes their
  // number between renders, which React refuses
  if (loading) return <PageSkeleton title="Produits & Services" subtitle="Articles réutilisables pour vos factures et devis" variant="table-only" rows={6} />;

  // « Exporter »: the catalogue as a CSV for Excel
  const exportCatalogue = () => {
    if (products.length === 0) { showToast('Aucun article à exporter.', true); return; }
    downloadBlob(csvBlob(CATALOGUE_CSV_HEADER, catalogueCsvRows(products)), `catalogue-${todayISO()}.csv`);
  };

  return (
    <>
      <Page
        title="Produits & Services"
        subtitle="Articles réutilisables pour vos factures et devis"
        actions={<>
          <button className="btn" onClick={exportCatalogue}><Icon name="download" ariaHidden /> Exporter</button>
          {writable && (
            <button className="btn btn-primary" onClick={openPanel}>
              <Icon name="plus" ariaHidden /> Nouvel article
            </button>
          )}
        </>}
      >
            <CatalogueTabs />
            <ProductTable levels={levels}
              writable={writable} deletable={deletable} onEdit={openEdit} onDelete={handleDelete} />
      </Page>

      {/* Slide-over: New item */}
      <div className={`scrim${panelOpen ? ' open' : ''}`} onClick={() => setPanelOpen(false)} />
      <div className={`new-inv-panel${panelOpen ? ' open' : ''}`} role="dialog" aria-label="Nouvel article" aria-modal="true">
        <div className="panel-slide-head">
          <div>
            <div className="panel-slide-title">{editId ? 'Modifier l\'article' : 'Nouvel article'}</div>
            <div className="panel-slide-sub">{editId ? 'Mettre à jour les informations' : 'Enregistrez-le une fois, réutilisez sur toute facture'}</div>
          </div>
          <button className="icon-btn" onClick={() => setPanelOpen(false)} aria-label="Fermer">
            <Icon name="x" size={15} ariaHidden />
          </button>
        </div>

        <div className="panel-body">
          {/* Type selector */}
          <div className="form-group">
            <label className="form-label">Type</label>
            <div className="seg">
              <button
                className={`seg-opt${fType === 'service' ? ' active' : ''}`}
                onClick={() => setFType('service')}
              >
                <Icon name="briefcase" ariaHidden /> Service
              </button>
              <button
                className={`seg-opt${fType === 'product' ? ' active' : ''}`}
                onClick={() => setFType('product')}
              >
                <Icon name="package" ariaHidden /> Produit
              </button>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Nom</label>
            <input type="text" className="form-input" placeholder="ex. Développement web"
              value={fName} onChange={e => setFName(e.target.value)} />
          </div>

          <div className="form-group">
            <label className="form-label">SKU / Référence</label>
            <input type="text" className="form-input" placeholder="ex. DEV-WEB"
              value={fSku} onChange={e => setFSku(e.target.value)} />
          </div>

          <div className="form-group">
            <label className="form-label">Description</label>
            <textarea className="form-input" rows={2} placeholder="Courte description affichée sur la ligne de facture…"
              value={fDesc} onChange={e => setFDesc(e.target.value)} style={{ resize: 'none', lineHeight: 1.5 }} />
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Prix unitaire</label>
              <div className="input-affix">
                <input type="number" min={0} value={fPrice}
                  onChange={e => setFPrice(parseFloat(e.target.value) || 0)} />
                <span className="suffix">F CFA</span>
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">Par</label>
              <select className="form-input" value={fUnit} onChange={e => setFUnit(e.target.value)}>
                {[...new Set([...UNITS, fUnit])].map(u => <option key={u}>{u}</option>)}
              </select>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">TVA par défaut</label>
            <div className="input-affix">
              <input type="number" min={0} value={fTax}
                onChange={e => setFTax(parseFloat(e.target.value) || 0)} />
              <span className="suffix">%</span>
            </div>
          </div>

          {/* Stock (PRO-247): goods only; the quantity itself is never typed here once it has started */}
          {fType === 'product' && (
            <div className="stk-box">
              <label className="stk-option">
                <input type="checkbox" checked={fTrack} onChange={e => setFTrack(e.target.checked)} />
                <span>Suivre le stock<small>Chaque facture émise sort ses quantités du stock.</small></span>
              </label>
              {fTrack && (
                <>
                  <div className="form-row">
                    {fSerials ? null : hasMovements(editId) ? (
                      <div className="form-group">
                        <span className="form-label">En stock</span>
                        <div className="stk-current">{fmtQty(levels?.[editId ?? '']?.qty ?? 0)} {fUnit}</div>
                      </div>
                    ) : (
                      <div className="form-group">
                        <label className="form-label" htmlFor="prd-opening">Stock de départ</label>
                        <div className="input-affix">
                          <input id="prd-opening" type="number" min={0} step="any" inputMode="decimal" placeholder="0" value={fOpening} onChange={e => setFOpening(e.target.value)} />
                          <span className="suffix">{fUnit}</span>
                        </div>
                      </div>
                    )}
                    <div className="form-group">
                      <label className="form-label" htmlFor="prd-alert">Seuil d’alerte · facultatif</label>
                      <div className="input-affix">
                        <input id="prd-alert" type="number" min={0} step="any" inputMode="decimal" value={fAlert} onChange={e => setFAlert(e.target.value)} />
                        <span className="suffix">{fUnit}</span>
                      </div>
                    </div>
                  </div>
                  <label className="stk-option stk-serial">
                    <input type="checkbox" checked={fSerials} disabled={hasMovements(editId)} onChange={e => setFSerials(e.target.checked)} />
                    <span>Suivre par numéro de série<small>Pour les ordinateurs, téléphones… Chaque unité a son numéro, demandé à l’entrée et à la vente.</small></span>
                  </label>
                  {fSerials && (
                    <div className="form-group stk-serial-label">
                      <label className="form-label" htmlFor="prd-serial-label">Nom du numéro</label>
                      <select id="prd-serial-label" className="form-input" value={fSerialLabel} onChange={e => setFSerialLabel(e.target.value === 'IMEI' ? 'IMEI' : 'N° de série')}>
                        <option>N° de série</option>
                        <option>IMEI</option>
                      </select>
                    </div>
                  )}
                  <p>
                    {fSerials
                      ? <>Les unités entrent en stock par une entrée de marchandise, chacune avec son numéro. <Link to="/stock">Voir le stock</Link>{hasMovements(editId) ? ' Ce choix ne peut plus changer : le produit a déjà des mouvements.' : ''}</>
                      : hasMovements(editId)
                      ? <>Le stock ne se tape pas ici : il change par une entrée de marchandise, une vente, un retour ou une correction. <Link to="/stock">Voir le stock</Link></>
                      : 'Ce qu’il y a en magasin aujourd’hui. Ensuite, Billio compte les ventes pour vous.'}
                  </p>
                </>
              )}
            </div>
          )}
        </div>

        <div className="panel-footer">
          <button className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setPanelOpen(false)}>
            Annuler
          </button>
          <button className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} onClick={submitItem}>
            <Icon name="check" ariaHidden /> Enregistrer
          </button>
        </div>
      </div>
      {deleteProduct && (
        <ConfirmModal
          title="Supprimer l'article"
          body={`Supprimer "${deleteProduct.name}" ? Cette action est irréversible.`}
          confirmLabel="Supprimer l'article"
          onConfirm={confirmDelete}
          onClose={() => setDeleteProduct(null)}
        />
      )}
    </>
  );
}
