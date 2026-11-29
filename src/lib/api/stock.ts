// Stock movements (PRO-247). Members read; openings, receipts and corrections are written here;
// sales and returns are written by the database when an invoice or a credit note is issued.

import { supabase } from '@/lib/supabase';
import { INITIAL_PRODUCTS, MOCK_TEAM } from '@/data';
import { isTracked, type StockKind, type StockLevels, type StockMovement } from '@/lib/stock';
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
  };
}

function mockLevels(): StockLevels {
  const out: StockLevels = {};
  // Oldest first, so the last one seen is the latest
  for (const m of [...mockMovements].reverse()) {
    out[m.productId] = { qty: (out[m.productId]?.qty ?? 0) + m.qty, lastAt: m.createdAt, lastKind: m.kind, lastInvoiceId: m.invoiceId, lastCreditNoteId: m.creditNoteId };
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
    };
  }
  return out;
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

export interface NewMovement {
  productId: string;
  kind: 'opening' | 'receipt' | 'correction';
  qty: number;
  movedAt?: string;
  supplier?: string;
  reference?: string;
  reason?: string;
  note?: string;
}

/** Records an opening stock, a goods receipt or a correction. The author is set by the database. */
export async function addStockMovement(orgId: string, m: NewMovement): Promise<StockMovement> {
  const clean = (v?: string) => v?.trim() || undefined;
  if (MOCK) {
    const row = seed(m.productId, m.qty, m.kind, 0, { movedAt: m.movedAt ?? new Date().toISOString().slice(0, 10), supplier: clean(m.supplier), reference: clean(m.reference), reason: clean(m.reason), note: clean(m.note) });
    mockMovements.unshift(row);
    return row;
  }
  const { data, error } = await supabase.from('stock_movements').insert({
    org_id: orgId, product_id: m.productId, kind: m.kind, qty: m.qty,
    ...(m.movedAt ? { moved_at: m.movedAt } : {}),
    supplier: clean(m.supplier) ?? null, reference: clean(m.reference) ?? null, reason: clean(m.reason) ?? null, note: clean(m.note) ?? null,
  }).select().single();
  if (error) throw error;
  return dbToMovement(data as Record<string, unknown>);
}

/** Why the database refused a movement, in the user's words; null for another error. */
export function stockError(err: unknown): string | null {
  const e = err as { hint?: string; code?: string } | null;
  if (e?.hint === 'stock_not_tracked') return 'Le stock de ce produit n’est pas suivi : activez « Suivre le stock » sur sa fiche.';
  if (e?.code === '23505') return 'Ce produit a déjà un stock de départ : utilisez une correction.';
  return null;
}

// Demo mode only: what the database triggers do when a document is issued
const demoTracked = (productId?: string) => !!productId && isTracked(mockTracked.get(productId) ?? INITIAL_PRODUCTS.find(p => p.id === productId));
const mockTracked = new Map<string, { type: 'product'; trackStock: boolean }>();
/** Demo mode: tells the in-memory stock that a product is (no longer) tracked. */
export function mockSetTracked(productId: string, tracked: boolean): void {
  if (MOCK) mockTracked.set(productId, { type: 'product', trackStock: tracked });
}
export function mockStockSale(invoiceId: string, lines: LineItem[]): void {
  if (!MOCK || mockMovements.some(m => m.invoiceId === invoiceId && m.kind === 'sale')) return;
  for (const l of lines) if (l.qty > 0 && demoTracked(l.productId)) mockMovements.unshift(seed(l.productId!, -l.qty, 'sale', 0, { invoiceId }));
}
export function mockStockReturn(cn: Pick<CreditNote, 'id' | 'lines'>): void {
  if (!MOCK || mockMovements.some(m => m.creditNoteId === cn.id)) return;
  for (const l of cn.lines) if (l.qty > 0 && l.restock !== false && demoTracked(l.productId)) mockMovements.unshift(seed(l.productId!, l.qty, 'return', 0, { creditNoteId: cn.id }));
}
