// Stock movements (PRO-247). Members read; openings, receipts and corrections are written here;
// sales and returns are written by the database when an invoice or a credit note is issued.

import { supabase } from '@/lib/supabase';
import { INITIAL_PRODUCTS, MOCK_TEAM } from '@/data';
import { isSerialTracked, isTracked, normSerial, type StockKind, type StockLevels, type StockMovement, type StockUnit } from '@/lib/stock';
import type { CreditNote, LineItem } from '@/lib/schemas';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

// Demo mode has no database: the movements live in memory, newest first
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const seed = (productId: string, qty: number, kind: StockKind, days: number, extra: Partial<StockMovement> = {}): StockMovement =>
  ({ id: crypto.randomUUID(), productId, qty, kind, movedAt: daysAgo(days).slice(0, 10), createdAt: daysAgo(days), byName: MOCK_TEAM[0].name, ...extra });
const mockMovements: StockMovement[] = MOCK ? [
  seed('10', -20, 'sale', 1, { invoiceId: 'INV-0041' }),
  seed('11', -38, 'sale', 3, { invoiceId: 'INV-0040' }),
  seed('10', 5, 'return', 8, { creditNoteId: 'AV-0009' }),
  seed('12', -30, 'sale', 7, { invoiceId: 'INV-0039' }),
  seed('10', 100, 'receipt', 9, { supplier: 'CIMAF', reference: 'Bon n° 4471' }),
  seed('10', -3, 'correction', 14, { reason: 'Casse' }),
  seed('13', -1, 'sale', 2, { invoiceId: 'INV-0041', serial: '5CD3471K2M' }),
  seed('13', 1, 'receipt', 9, { supplier: 'Burkina Informatique', reference: 'Bon n° 882', serial: '5CD3471K2M' }),
  seed('13', 1, 'receipt', 9, { supplier: 'Burkina Informatique', reference: 'Bon n° 882', serial: '5CD3471K2P' }),
  seed('13', 1, 'receipt', 9, { supplier: 'Burkina Informatique', reference: 'Bon n° 882', serial: '5CD3471K2R' }),
  seed('14', 1, 'receipt', 12, { supplier: 'Sahel Mobile', reference: 'BL-0451', serial: '350123456789012' }),
  seed('14', 1, 'receipt', 12, { supplier: 'Sahel Mobile', reference: 'BL-0451', serial: '350123456789020' }),
  seed('11', 50, 'opening', 30),
  seed('12', 30, 'opening', 30),
  seed('10', 46, 'opening', 30),
] : [];

function dbToMovement(row: Record<string, unknown>): StockMovement {
  const text = (v: unknown) => v ? String(v) : undefined;
  return {
    id:           String(row.id),
    productId:    String(row.product_id),
    qty:          Number(row.qty),
    kind:         row.kind as StockKind,
    movedAt:      String(row.moved_at),
    createdAt:    String(row.created_at),
    invoiceId:    text(row.invoice_id),
    creditNoteId: text(row.credit_note_id),
    supplier:     text(row.supplier),
    reference:    text(row.reference),
    reason:       text(row.reason),
    note:         text(row.note),
    byName:       text(row.created_by_name),
    serial:       text(row.serial),
  };
}

function mockLevels(): StockLevels {
  const out: StockLevels = {};
  // Oldest first, so the last one seen is the latest
  for (const m of [...mockMovements].reverse()) {
    out[m.productId] = { qty: (out[m.productId]?.qty ?? 0) + m.qty, lastAt: m.createdAt, lastKind: m.kind, lastInvoiceId: m.invoiceId, lastCreditNoteId: m.creditNoteId, lastReference: m.reference?.trim() || undefined };
  }
  return out;
}

/** What is left of each product that has movements, and its last movement. */
export async function fetchStockLevels(orgId: string): Promise<StockLevels> {
  if (MOCK) return mockLevels();
  // Every page: past the API's row cap a missing product would read as an empty stock
  const PAGE = 1000;
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('product_stock').select('*').eq('org_id', orgId).order('product_id').range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as Record<string, unknown>[]));
    if (!data || data.length < PAGE) break;
  }
  const out: StockLevels = {};
  for (const r of rows) {
    out[String(r.product_id)] = {
      qty: Number(r.qty),
      lastAt: r.last_at ? String(r.last_at) : undefined,
      lastKind: (r.last_kind ?? undefined) as StockKind | undefined,
      lastInvoiceId: r.last_invoice_id ? String(r.last_invoice_id) : undefined,
      lastCreditNoteId: r.last_credit_note_id ? String(r.last_credit_note_id) : undefined,
      // Absent before 20261219_stock_last_reference: the label then reads « Entrée » alone
      lastReference: typeof r.last_reference === 'string' && r.last_reference.trim() ? r.last_reference.trim() : undefined,
    };
  }
  return out;
}

/**
 * The Stock page's pace of sales, in one read: per product, the quantity sold over the 30 days up
 * to `today` (a sale's qty is negative in the ledger; it is counted here as a positive quantity;
 * returns are not taken off) and the time of its latest sale in that window
 * (for « 1 vendu cette semaine »).
 */
export async function fetchRecentSales(orgId: string, today: Date = new Date()): Promise<{ sold: Map<string, number>; lastSaleAt: Map<string, string> }> {
  const since = new Date(today.getTime() - 30 * 86_400_000).toISOString();
  const sold = new Map<string, number>();
  const lastSaleAt = new Map<string, string>();
  const add = (productId: string, qty: number, at: string) => {
    sold.set(productId, (sold.get(productId) ?? 0) - qty);
    const prev = lastSaleAt.get(productId);
    if (!prev || Date.parse(at) > Date.parse(prev)) lastSaleAt.set(productId, at);
  };
  if (MOCK) {
    for (const m of mockMovements) if (m.kind === 'sale' && m.createdAt >= since) add(m.productId, m.qty, m.createdAt);
    return { sold, lastSaleAt };
  }
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('stock_movements').select('product_id, qty, created_at')
      .eq('org_id', orgId).eq('kind', 'sale').gte('created_at', since)
      .order('id').range(from, from + PAGE - 1);
    if (error) throw error;
    for (const r of (data ?? []) as { product_id: unknown; qty: unknown; created_at: unknown }[]) add(String(r.product_id), Number(r.qty), String(r.created_at));
    if (!data || data.length < PAGE) break;
  }
  return { sold, lastSaleAt };
}

/** A product's movements, newest first. */
export const MOVEMENTS_LIMIT = 200;
export async function fetchProductMovements(orgId: string, productId: string, limit = MOVEMENTS_LIMIT): Promise<StockMovement[]> {
  if (MOCK) return mockMovements.filter(m => m.productId === productId);
  const { data, error } = await supabase.from('stock_movements').select('*')
    .eq('org_id', orgId).eq('product_id', productId)
    .order('created_at', { ascending: false }).order('id').limit(limit);
  if (error) throw error;
  return (data ?? []).map(r => dbToMovement(r as Record<string, unknown>));
}

/** What an invoice took out of stock, and what its credit notes brought back. */
export async function fetchInvoiceMovements(orgId: string, invoiceId: string, creditNoteIds: string[] = []): Promise<StockMovement[]> {
  if (MOCK) return mockMovements.filter(m => m.invoiceId === invoiceId || (m.creditNoteId && creditNoteIds.includes(m.creditNoteId)));
  const sales = supabase.from('stock_movements').select('*').eq('org_id', orgId).eq('invoice_id', invoiceId);
  const returns = creditNoteIds.length
    ? supabase.from('stock_movements').select('*').eq('org_id', orgId).in('credit_note_id', creditNoteIds)
    : null;
  const [s, r] = await Promise.all([sales, returns]);
  if (s.error) throw s.error;
  if (r?.error) throw r.error;
  return [...(s.data ?? []), ...(r?.data ?? [])].map(x => dbToMovement(x as Record<string, unknown>));
}

function unitsOf(moves: StockMovement[]): StockUnit[] {
  const by = new Map<string, StockUnit & { sum: number }>();
  // Oldest first, so the last one seen is the latest
  for (const m of [...moves].reverse()) {
    if (!m.serial) continue;
    const key = `${m.productId}/${m.serial}`;
    const u = by.get(key) ?? { productId: m.productId, serial: m.serial, inStock: false, sum: 0 };
    u.sum += m.qty; u.inStock = u.sum > 0; u.lastAt = m.createdAt; u.lastKind = m.kind;
    if (m.kind === 'sale') u.soldInvoiceId = m.invoiceId;
    by.set(key, u);
  }
  return [...by.values()].map(u => ({ productId: u.productId, serial: u.serial, inStock: u.inStock, lastAt: u.lastAt, lastKind: u.lastKind, soldInvoiceId: u.soldInvoiceId }));
}

function dbToUnit(r: Record<string, unknown>): StockUnit {
  return {
    productId: String(r.product_id), serial: String(r.serial), inStock: r.in_stock === true,
    lastAt: r.last_at ? String(r.last_at) : undefined, lastKind: (r.last_kind ?? undefined) as StockKind | undefined,
    soldInvoiceId: r.sold_invoice_id ? String(r.sold_invoice_id) : undefined,
  };
}

/** The units of products followed by serial number: those in stock (the default), or every known one. */
export async function fetchUnits(orgId: string, productIds: string[], all = false): Promise<StockUnit[]> {
  if (productIds.length === 0) return [];
  if (MOCK) return unitsOf(mockMovements).filter(u => productIds.includes(u.productId) && (all || u.inStock));
  const PAGE = 1000;
  const out: StockUnit[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from('product_units').select('*').eq('org_id', orgId).in('product_id', productIds);
    if (!all) q = q.eq('in_stock', true);
    const { data, error } = await q.order('product_id').order('serial').range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data ?? []).map(r => dbToUnit(r as Record<string, unknown>)));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** The units whose number contains the text (the search box), newest first; at most 20. */
export async function findUnits(orgId: string, text: string): Promise<StockUnit[]> {
  const q = normSerial(text);
  if (q.length < 3) return [];
  if (MOCK) return unitsOf(mockMovements).filter(u => u.serial.includes(q)).slice(0, 20);
  const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const { data, error } = await supabase.from('product_units').select('*').eq('org_id', orgId).ilike('serial', pattern).order('last_at', { ascending: false }).limit(20);
  if (error) throw error;
  return (data ?? []).map(r => dbToUnit(r as Record<string, unknown>));
}

/** Everything that happened to one unit, newest first. */
export async function fetchUnitHistory(orgId: string, productId: string, serial: string): Promise<StockMovement[]> {
  if (MOCK) return mockMovements.filter(m => m.productId === productId && m.serial === serial);
  const { data, error } = await supabase.from('stock_movements').select('*')
    .eq('org_id', orgId).eq('product_id', productId).eq('serial', serial)
    .order('created_at', { ascending: false }).order('id');
  if (error) throw error;
  return (data ?? []).map(r => dbToMovement(r as Record<string, unknown>));
}

/** A goods receipt of a product followed by serial number: one movement per unit, all or none. */
export async function addUnits(orgId: string, productId: string, serials: string[], info: { movedAt?: string; supplier?: string; reference?: string } = {}): Promise<void> {
  const clean = (v?: string) => v?.trim() || undefined;
  if (MOCK) {
    const known = unitsOf(mockMovements).filter(u => u.productId === productId && u.inStock).map(u => u.serial);
    const dup = serials.find(s => known.includes(s));
    if (dup) throw Object.assign(new Error('serial_in_stock'), { hint: 'serial_in_stock', details: `Serial number ${dup}` });
    for (const s of serials) mockMovements.unshift(seed(productId, 1, 'receipt', 0, { serial: s, supplier: clean(info.supplier), reference: clean(info.reference) }));
    return;
  }
  const { error } = await supabase.from('stock_movements').insert(serials.map(serial => ({
    org_id: orgId, product_id: productId, kind: 'receipt', qty: 1, serial,
    ...(info.movedAt ? { moved_at: info.movedAt } : {}),
    supplier: clean(info.supplier) ?? null, reference: clean(info.reference) ?? null,
  })));
  if (error) throw error;
}

export interface NewMovement {
  productId: string;
  kind: 'opening' | 'receipt' | 'correction';
  qty: number;
  movedAt?: string;
  supplier?: string;
  reference?: string;
  reason?: string;
  note?: string;
  /** The unit, for a product followed by serial number (then qty is 1 or −1) */
  serial?: string;
}

/** Records an opening stock, a goods receipt or a correction. The author is set by the database. */
export async function addStockMovement(orgId: string, m: NewMovement): Promise<StockMovement> {
  const clean = (v?: string) => v?.trim() || undefined;
  if (MOCK) {
    const row = seed(m.productId, m.qty, m.kind, 0, { movedAt: m.movedAt ?? new Date().toISOString().slice(0, 10), supplier: clean(m.supplier), reference: clean(m.reference), reason: clean(m.reason), note: clean(m.note), serial: m.serial });
    mockMovements.unshift(row);
    return row;
  }
  const { data, error } = await supabase.from('stock_movements').insert({
    org_id: orgId, product_id: m.productId, kind: m.kind, qty: m.qty,
    ...(m.movedAt ? { moved_at: m.movedAt } : {}),
    supplier: clean(m.supplier) ?? null, reference: clean(m.reference) ?? null, reason: clean(m.reason) ?? null, note: clean(m.note) ?? null,
    ...(m.serial ? { serial: m.serial } : {}),
  }).select().single();
  if (error) throw error;
  return dbToMovement(data as Record<string, unknown>);
}

/** Why the database refused a movement, in the user's words; null for another error. */
export function stockError(err: unknown): string | null {
  const e = err as { hint?: string; code?: string; details?: string } | null;
  const which = e?.details?.startsWith('Serial number ') ? ` (${e.details.slice(14)})` : '';
  if (e?.hint === 'serial_in_stock') return `Ce numéro est déjà en stock${which}.`;
  if (e?.hint === 'serial_not_in_stock') return `Cette unité n’est plus en stock${which} : elle a déjà été vendue ou retirée.`;
  if (e?.hint === 'serial_required') return 'Chaque unité de ce produit a besoin de son numéro de série.';
  if (e?.hint === 'serials_required') return 'Indiquez le numéro de série de chaque unité vendue, une seule fois.';
  if (e?.hint === 'serials_locked') return 'Le suivi par numéro de série ne peut plus changer : ce produit a déjà des mouvements de stock.';
  if (e?.hint === 'stock_not_tracked') return 'Le stock de ce produit n’est pas suivi : activez « Suivre le stock » sur sa fiche.';
  if (e?.code === '23505') return 'Ce produit a déjà un stock de départ : utilisez une correction.';
  return null;
}

// Demo mode only: what the database triggers do when a document is issued
const demoProduct = (productId?: string) => productId ? mockTracked.get(productId) ?? INITIAL_PRODUCTS.find(p => p.id === productId) : undefined;
const demoTracked = (productId?: string) => isTracked(demoProduct(productId));
const mockTracked = new Map<string, { type: 'product'; trackStock: boolean; trackSerials?: boolean }>();
/** Demo mode: tells the in-memory stock that a product is (no longer) tracked. */
export function mockSetTracked(productId: string, tracked: boolean, serials = false): void {
  if (MOCK) mockTracked.set(productId, { type: 'product', trackStock: tracked, trackSerials: tracked && serials });
}
export function mockStockSale(invoiceId: string, lines: LineItem[]): void {
  if (!MOCK || mockMovements.some(m => m.invoiceId === invoiceId && m.kind === 'sale')) return;
  for (const l of lines) {
    if (!(l.qty > 0) || !demoTracked(l.productId)) continue;
    if (isSerialTracked(demoProduct(l.productId))) {
      for (const s of l.serials ?? []) {
        const serial = normSerial(s);
        // A number never seen before is created and sold at once
        if (!mockMovements.some(m => m.productId === l.productId && m.serial === serial)) mockMovements.unshift(seed(l.productId!, 1, 'receipt', 0, { serial, note: 'Créé à la vente' }));
        mockMovements.unshift(seed(l.productId!, -1, 'sale', 0, { invoiceId, serial }));
      }
    } else mockMovements.unshift(seed(l.productId!, -l.qty, 'sale', 0, { invoiceId }));
  }
}
export function mockStockReturn(cn: Pick<CreditNote, 'id' | 'lines'>): void {
  if (!MOCK || mockMovements.some(m => m.creditNoteId === cn.id)) return;
  for (const l of cn.lines) {
    if (!demoTracked(l.productId)) continue;
    if (isSerialTracked(demoProduct(l.productId))) {
      for (const u of l.units ?? []) if (u.restock !== false) mockMovements.unshift(seed(l.productId!, 1, 'return', 0, { creditNoteId: cn.id, serial: normSerial(u.serial) }));
    } else if (l.qty > 0 && l.restock !== false) mockMovements.unshift(seed(l.productId!, l.qty, 'return', 0, { creditNoteId: cn.id }));
  }
}
