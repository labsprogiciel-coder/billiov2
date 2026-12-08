// The Stock list, lot 3 (« à réapprovisionner d’abord »): the words and the order of the table,
// the figures of its strip, and what a receipt or a correction made in a dialog says and undoes.
// Kept free of React so it can be tested.

import { CORRECTION_REASONS, daysOfStockLeft, fmtQty, isTracked, stockQty, stockState, type StockKind, type StockLevel, type StockLevels, type StockMovement, type StockState } from '@/lib/stock';
import type { NewMovement } from '@/lib/api/stock';
import { money } from '@/lib/dashboard-summary';
import type { Product } from '@/lib/schemas';

const NBSP = ' ';
const DAY_MS = 86_400_000;

/** A quantity as shown in a sentence: grouped with non-breaking spaces, true minus sign. */
export const qtyText = (n: number): string => fmtQty(n).replace(/\u202f/g, NBSP);

/**
 * A unit in the plural when the quantity asks for it (French: 2 and more). « sac » → « sacs »,
 * « seau » → « seaux », « sac de 50 kg » → « sacs de 50 kg »; symbols (« kg », « m² », « L ») and
 * words ending in s, x or z stay as they are.
 */
export function unitFor(unit: string, n: number): string {
  const u = unit.trim();
  if (!u || Math.abs(n) < 2) return u;
  const space = u.indexOf(' ');
  const word = space < 0 ? u : u.slice(0, space);
  const rest = space < 0 ? '' : u.slice(space);
  return pluralWord(word) + rest;
}

function pluralWord(w: string): string {
  if (w.length <= 2 || w.includes('.') || !/[aeiouyàâäéèêëîïôöûü]/i.test(w) || /[sxz]$/i.test(w)) return w;
  if (/(eau|au|eu)$/i.test(w)) return `${w}x`;
  return `${w}s`;
}

/** « 200 sacs », « 0 sac », « 1,5 kg ». */
export const qtyWithUnit = (n: number, unit: string): string => `${qtyText(n)}${NBSP}${unitFor(unit, n)}`.trimEnd();

/** The grey line under a product: « vendu 120 sacs en 30 j », « aucune vente en 30 j ». */
export function soldLine(sold30: number | undefined, unit: string): string {
  return sold30 && sold30 > 0 ? `vendu ${qtyWithUnit(sold30, unit)} en 30${NBSP}j` : `aucune vente en 30${NBSP}j`;
}

/** The grey line under « En stock »: « ≈ 6 jours de ventes », « ≈ 0 jour de ventes » at 0, « sans vente récente » without sales
 *  (the product's own line already says « aucune vente en 30 j »). */
export function daysLine(qty: number, sold30: number | undefined): string {
  if (qty <= 0) return `≈${NBSP}0${NBSP}jour de ventes`;
  if (!sold30 || sold30 <= 0) return 'sans vente récente';
  const d = daysOfStockLeft(qty, sold30) ?? 0;
  if (d > 365) return `plus d’un an de ventes`;
  return `≈${NBSP}${d}${NBSP}${d >= 2 ? 'jours' : 'jour'} de ventes`;
}

/** The short words of the last movement: « Sortie », « Entrée »… */
export const MOVE_SHORT: Record<StockKind, string> = {
  opening: 'Stock de départ',
  receipt: 'Entrée',
  sale: 'Sortie',
  return: 'Retour',
  correction: 'Correction',
};

/**
 * The words of a product's last movement: « Sortie · FAC-0142 », « Retour · AV-0009 »,
 * « Entrée · BL-0451 », or the kind alone when the movement names no document. An invoice or a
 * credit note comes before a typed reference. Null without a last movement.
 */
export function lastMoveText(
  l: Pick<StockLevel, 'lastKind' | 'lastInvoiceId' | 'lastCreditNoteId' | 'lastReference'>,
  invoiceLabel: (id: string) => string = id => id,
): string | null {
  if (!l.lastKind) return null;
  const doc = l.lastInvoiceId ? invoiceLabel(l.lastInvoiceId) : l.lastCreditNoteId || l.lastReference?.trim();
  return `${MOVE_SHORT[l.lastKind]}${doc ? ` · ${doc}` : ''}`;
}

/** The local day (YYYY-MM-DD) of a moment. */
const localDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** « aujourd’hui », « hier », « il y a 9 j », from a timestamp. */
export function agoLine(at: string, now: Date = new Date()): string {
  const then = new Date(at);
  if (Number.isNaN(then.getTime())) return '';
  const n = Math.round((Date.parse(`${localDay(now)}T00:00:00Z`) - Date.parse(`${localDay(then)}T00:00:00Z`)) / DAY_MS);
  if (n <= 0) return 'aujourd’hui';
  if (n === 1) return 'hier';
  return `il y a ${n}${NBSP}j`;
}

// ---------- Groups and order ----------

export type StockGroup = 'restock' | 'ok';

export const stockGroupOf = (qty: number, alert?: number): StockGroup => stockState(qty, alert) === 'ok' ? 'ok' : 'restock';

/** How far below its threshold a product is (0 at zero stock); its stock alone without a threshold. */
const fill = (qty: number, alert?: number) => alert && alert > 0 ? qty / alert : qty;

/**
 * The tracked products in the table's order: « À réapprovisionner » first (ruptures, then under the
 * threshold, the emptiest first), then « En stock » in alphabetical order.
 */
export function stockRowOrder(products: Product[], levels: StockLevels): Product[] {
  const rank = (p: Product) => {
    const qty = stockQty(levels, p.id);
    const s = stockState(qty, p.stockAlert);
    return s === 'out' ? 0 : s === 'low' ? 1 : 2;
  };
  const byName = (a: Product, b: Product) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
  return products.filter(isTracked).sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra < 2) {
      const d = fill(stockQty(levels, a.id), a.stockAlert) - fill(stockQty(levels, b.id), b.stockAlert);
      if (d !== 0) return d;
    }
    return byName(a, b);
  });
}

const products = (n: number) => `${n}${NBSP}${n >= 2 ? 'produits' : 'produit'}`;

/** « 5 produits · 2 en rupture », « 13 produits · ordre alphabétique ». */
export function stockGroupSummary(group: StockGroup, rows: Product[], levels: StockLevels): string {
  if (group === 'ok') return `${products(rows.length)} · ordre alphabétique`;
  const out = rows.filter(p => stockQty(levels, p.id) <= 0).length;
  return out > 0 ? `${products(rows.length)} · ${out} en rupture` : products(rows.length);
}

// ---------- Strip ----------

export interface StockStripFigures {
  tracked: number;
  /** Under the threshold, ruptures included */
  under: number;
  out: number;
  /** Ruptures that sold over the last 7 days */
  outSoldThisWeek: number;
  /** The names of the ruptures, in the table's order */
  outNames: string[];
  /** Stock left at the selling price, F CFA */
  value: number;
}

export function stockStripFigures(list: Product[], levels: StockLevels, lastSaleAt: Map<string, string> | null, now: Date = new Date()): StockStripFigures {
  const weekAgo = now.getTime() - 7 * DAY_MS;
  const ordered = stockRowOrder(list, levels);
  let under = 0, out = 0, outSoldThisWeek = 0, value = 0;
  const outNames: string[] = [];
  for (const p of ordered) {
    const qty = stockQty(levels, p.id);
    const s = stockState(qty, p.stockAlert);
    if (s !== 'ok') under++;
    if (s === 'out') {
      out++;
      outNames.push(p.name);
      const last = lastSaleAt?.get(p.id);
      if (last && Date.parse(last) >= weekAgo) outSoldThisWeek++;
    }
    if (qty > 0) value += qty * (p.price ?? 0);
  }
  return { tracked: ordered.length, under, out, outSoldThisWeek, outNames, value };
}

export interface StockStripItem {
  label: string;
  value: string;
  unit?: string;
  note: string;
  tone?: 'late' | 'good';
  delta?: { text: string; tone?: 'good' | 'late' };
}

/** The three cards above the table. Without the sales (not read), no « vendu cette semaine » pill. */
export function stockStripItems(f: StockStripFigures, salesKnown: boolean): StockStripItem[] {
  const word = (n: number) => n >= 2 ? 'produits' : 'produit';
  const amount = money(f.value);
  return [
    {
      label: 'Sous le seuil', value: String(f.under), unit: word(f.under),
      note: `sur ${products(f.tracked)} suivi${f.tracked >= 2 ? 's' : ''}`,
    },
    {
      label: 'En rupture', value: String(f.out), unit: word(f.out),
      delta: salesKnown && f.outSoldThisWeek > 0
        ? { text: `${f.outSoldThisWeek} vendu${f.outSoldThisWeek >= 2 ? 's' : ''} cette semaine`, tone: 'late' }
        : undefined,
      note: f.out > 0 ? f.outNames.join(', ') : 'aucun produit à zéro',
      tone: f.out > 0 ? undefined : 'good',
    },
    {
      label: 'Valeur en stock',
      // « 4,6 M » or « 45 000 »: the unit goes beside, in small
      value: amount.replace(/\u00a0F$/, ''), unit: 'F CFA',
      note: `au prix de vente · ${products(f.tracked)}`,
    },
  ];
}

// ---------- Dialog: receipt and correction ----------

/** A typed quantity: « 200 », « 1,5 », « −3 », « +5 »; NaN when empty or not a number. */
export function readQty(text: string): number {
  const t = text.replace(/[\s\u00a0\u202f]/g, '').replace(/\u2212/g, '-').replace(',', '.');
  if (t === '' || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return NaN;
  return Number(t);
}

/** The word of a state in the dialog's live line. */
export const STATE_SHORT: Record<StockState, string> = { ok: 'OK', low: 'Bas', out: 'Rupture' };

export type CorrectionInput = 'counted' | 'delta';

/**
 * What a correction typed in the dialog records: the difference with the current stock, or why
 * it can't be recorded.
 */
export function correctionFrom(input: CorrectionInput, text: string, current: number): { delta: number } | { error: string } {
  const n = readQty(text);
  if (!Number.isFinite(n)) return { error: input === 'counted' ? 'Indiquez le stock compté.' : 'Indiquez l’écart, par exemple −3 ou +5.' };
  if (input === 'counted') {
    if (n < 0) return { error: 'Le stock compté ne peut pas être négatif.' };
    if (n === current) return { error: 'Le stock compté est égal au stock actuel : rien à corriger.' };
    return { delta: n - current };
  }
  if (n === 0) return { error: 'Un écart de 0 ne change rien.' };
  // Only an écart that lowers the stock is refused below zero: one that raises an oversold stock is fine
  if (n < 0 && current + n < 0) return { error: `L’écart ferait passer le stock sous zéro (${qtyText(current + n)}).` };
  return { delta: n };
}

/** The reasons offered for a correction (« Annulation » is kept for « Annuler »). */
export const DIALOG_REASONS = CORRECTION_REASONS;

/** The reason of the inverse movement written by « Annuler ». */
export const UNDO_REASON = 'Annulation';

/** The movement « Annuler » writes: the same quantity the other way, as a correction. */
export function undoMovement(m: Pick<StockMovement, 'productId' | 'qty' | 'kind' | 'reference'>): NewMovement {
  const what = m.kind === 'receipt' ? `entrée annulée${m.reference ? ` (${m.reference})` : ''}` : 'correction annulée';
  return { productId: m.productId, kind: 'correction', qty: -m.qty, reason: UNDO_REASON, note: what };
}

/** « Entrée enregistrée : +200 seaux · Peinture 20 L · stock 8 → 208 ». */
export function moveConfirmText(kind: 'receipt' | 'correction', qty: number, unit: string, productName: string, before: number): string {
  const head = kind === 'receipt' ? 'Entrée enregistrée' : 'Correction enregistrée';
  const signed = `${qty > 0 ? '+' : ''}${qtyWithUnit(qty, unit)}`;
  return `${head}${NBSP}: ${signed} · ${productName} · stock ${qtyText(before)} → ${qtyText(before + qty)}`;
}

/** The grey line after it: what « Annuler » does, and where the row goes once the line is gone. */
export function moveConfirmSub(before: number, after: number, alert?: number): string {
  const from = stockGroupOf(before, alert), to = stockGroupOf(after, alert);
  const undo = `«${NBSP}Annuler${NBSP}» ajoute un mouvement «${NBSP}Annulation${NBSP}»`;
  if (from === to) return undo;
  return `${undo} · passe dans «${NBSP}${to === 'ok' ? 'En stock' : 'À réapprovisionner'}${NBSP}» dans 8${NBSP}s`;
}

/** The suppliers named on a product's past receipts, most recent first, for the dialog's list. */
export function pastSuppliers(moves: Pick<StockMovement, 'kind' | 'supplier'>[]): string[] {
  const out: string[] = [];
  for (const m of moves) {
    const s = m.kind === 'receipt' ? m.supplier?.trim() : undefined;
    if (s && !out.some(x => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}
