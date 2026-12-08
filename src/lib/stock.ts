// Stock (PRO-247): what is left of each good, as the sum of its movements. The database writes
// the exits (invoice issued) and the returns (credit note issued); here are the figures the
// screens show around them. Kept free of React so it can be tested.

import type { LineItem, Product } from '@/lib/schemas';

export type StockKind = 'opening' | 'receipt' | 'sale' | 'return' | 'correction';

export interface StockMovement {
  id: string;
  productId: string;
  /** Signed: exits are negative */
  qty: number;
  kind: StockKind;
  movedAt: string;
  createdAt: string;
  invoiceId?: string;
  creditNoteId?: string;
  supplier?: string;
  reference?: string;
  reason?: string;
  note?: string;
  byName?: string;
  /** The unit moved, for a product followed by serial number */
  serial?: string;
}

export interface StockLevel {
  qty: number;
  lastAt?: string;
  lastKind?: StockKind;
  lastInvoiceId?: string;
  lastCreditNoteId?: string;
  /** The reference typed with the last movement (a receipt's delivery note), when it has one. */
  lastReference?: string;
}

/** Quantity left per product id. A tracked product without any movement has none: it counts as 0. */
export type StockLevels = Record<string, StockLevel>;

export const STOCK_KIND_LABEL: Record<StockKind, string> = {
  opening: 'Stock de départ',
  receipt: 'Entrée de marchandise',
  sale: 'Vente',
  return: 'Retour',
  correction: 'Correction',
};

/** Why a count differs from the books; stored with the correction. */
export const CORRECTION_REASONS = ['Inventaire', 'Casse', 'Vol ou perte', 'Erreur de saisie', 'Usage interne'] as const;

/** Whether the stock of this item is followed: goods only, never a service. */
export const isTracked = (p: Pick<Product, 'type' | 'trackStock'> | undefined): boolean => !!p && p.type === 'product' && p.trackStock === true;

/** Whether each unit of this good has its own number. */
export const isSerialTracked = (p: Pick<Product, 'type' | 'trackStock' | 'trackSerials'> | undefined): boolean => isTracked(p) && p?.trackSerials === true;

/** A serial number as stored and compared: trimmed, upper case. */
export const normSerial = (s: string): string => s.trim().toUpperCase();

/** The numbers typed or scanned into a field: one per line, or separated by commas or semicolons; no duplicates. */
export function parseSerials(text: string): string[] {
  return [...new Set(text.split(/[\n,;]+/).map(normSerial).filter(Boolean))];
}

/**
 * What a document prints under a line for its units: « N° de série : A, B », or « IMEI : … » when
 * every number is one (15 digits). Empty for a line without units. Credit note lines name theirs
 * in `units`.
 */
export function serialsNote(l: { serials?: string[]; units?: { serial: string }[] }): string {
  const list = (l.serials?.length ? l.serials : (l.units ?? []).map(u => u.serial)).map(normSerial).filter(Boolean);
  if (list.length === 0) return '';
  return `${list.every(s => /^\d{15}$/.test(s)) ? 'IMEI' : 'N° de série'} : ${list.join(', ')}`;
}

/** One unit of a product followed by serial number. */
export interface StockUnit {
  productId: string;
  serial: string;
  inStock: boolean;
  lastAt?: string;
  lastKind?: StockKind;
  /** The invoice that last sold it */
  soldInvoiceId?: string;
}

/** The units a document's lines name more than once (a unit is sold once). */
export function duplicateSerials(lines: Pick<LineItem, 'productId' | 'serials'>[]): string[] {
  const seen = new Set<string>(), twice = new Set<string>();
  for (const l of lines) for (const s of l.serials ?? []) {
    const key = `${l.productId ?? ''}/${normSerial(s)}`;
    if (seen.has(key)) twice.add(normSerial(s)); else seen.add(key);
  }
  return [...twice];
}

/**
 * Why a document's lines can't be issued yet as far as units go, by line id: each unit sold of a
 * product followed by serial number is named, once (the database checks the same at issue).
 */
export function serialProblems(lines: LineItem[], products: Product[]): Record<string, string> {
  const byId = new Map(products.map(p => [p.id, p]));
  const twice = new Set(duplicateSerials(lines.filter(l => isSerialTracked(byId.get(l.productId ?? '')))));
  const out: Record<string, string> = {};
  for (const l of lines) {
    const p = l.productId ? byId.get(l.productId) : undefined;
    if (!isSerialTracked(p) || !(l.qty > 0)) continue;
    const label = p?.serialLabel === 'IMEI' ? 'l’IMEI' : 'le numéro de série';
    const named = new Set((l.serials ?? []).map(normSerial)).size;
    const dup = (l.serials ?? []).map(normSerial).find(s => twice.has(s));
    if (!Number.isInteger(l.qty)) out[l.id] = 'La quantité doit être un nombre entier d’unités.';
    else if (dup) out[l.id] = `L’unité ${dup} est indiquée deux fois.`;
    else if (named !== l.qty) out[l.id] = `Indiquez ${label} de chaque unité (${named} sur ${l.qty}).`;
  }
  return out;
}

export const stockQty = (levels: StockLevels, productId: string): number => levels[productId]?.qty ?? 0;

export type StockState = 'ok' | 'low' | 'out';

/** « Rupture » at zero or below, « Stock bas » under the alert threshold. */
export function stockState(qty: number, alert?: number): StockState {
  if (qty <= 0) return 'out';
  return alert !== undefined && qty < alert ? 'low' : 'ok';
}

export const STOCK_STATE_LABEL: Record<StockState, string> = { ok: 'En stock', low: 'Stock bas', out: 'Rupture' };

/** A quantity as shown: French grouping, a true minus sign, no trailing zeros. */
export function fmtQty(n: number): string {
  const abs = Math.abs(n).toLocaleString('fr-FR', { maximumFractionDigits: 3 });
  return n < 0 ? `−${abs}` : abs;
}

/** A movement's quantity, always signed. */
export const fmtDelta = (n: number): string => n > 0 ? `+${fmtQty(n)}` : fmtQty(n);

export interface LineStock {
  /** In stock now */
  stock: number;
  /** After this document: the stock less everything the document takes of this product */
  after: number;
  /** ok: enough; short: the document takes more than the stock; out: nothing was left already */
  level: 'ok' | 'short' | 'out';
}

/**
 * What each line of a draft does to the stock, by line id; only lines of tracked goods. Several
 * lines of the same product share its stock: each shows what is left after the whole document.
 */
export function linesStock(lines: LineItem[], products: Product[], levels: StockLevels): Record<string, LineStock> {
  const byId = new Map(products.map(p => [p.id, p]));
  const taken: Record<string, number> = {};
  for (const l of lines) {
    if (l.productId && isTracked(byId.get(l.productId)) && l.qty > 0) taken[l.productId] = (taken[l.productId] ?? 0) + l.qty;
  }
  const out: Record<string, LineStock> = {};
  for (const l of lines) {
    if (!l.productId || !isTracked(byId.get(l.productId))) continue;
    const stock = stockQty(levels, l.productId);
    const after = stock - (taken[l.productId] ?? 0);
    out[l.id] = { stock, after, level: after >= 0 ? 'ok' : stock <= 0 ? 'out' : 'short' };
  }
  return out;
}

/** How many lines of the document sell more than the stock holds (the editor warns, never blocks). */
export const shortLines = (stock: Record<string, LineStock>): number => Object.values(stock).filter(s => s.level !== 'ok').length;

/** The stock after each movement, for a history given newest first. */
export function runningStock(movements: StockMovement[], current: number): number[] {
  const out: number[] = [];
  let after = current;
  for (const m of movements) { out.push(after); after -= m.qty; }
  return out;
}

/** The difference a count records; null when it changes nothing or isn't a valid count. */
export function correctionDelta(current: number, counted: number): number | null {
  if (!Number.isFinite(counted) || counted < 0) return null;
  const delta = counted - current;
  return delta === 0 ? null : delta;
}

/** Whole days the stock lasts at the pace of the last 30 days; null when nothing sold, 0 when out. */
export function daysOfStockLeft(qtyInStock: number, sold30: number | undefined): number | null {
  if (qtyInStock <= 0) return 0;
  if (!sold30 || sold30 <= 0) return null;
  return Math.floor(qtyInStock / (sold30 / 30));
}

/** The stock as CSV rows, for « Exporter ». */
export const STOCK_CSV_HEADER = ['Code', 'Produit', 'Unité', 'En stock', 'Seuil d’alerte', 'État'];
export function stockCsvRows(products: Product[], levels: StockLevels): (string | number)[][] {
  return products.filter(isTracked).map(p => {
    const qty = stockQty(levels, p.id);
    return [p.sku === '—' ? '' : p.sku, p.name, p.unit, qty, p.stockAlert ?? '', STOCK_STATE_LABEL[stockState(qty, p.stockAlert)]];
  });
}
