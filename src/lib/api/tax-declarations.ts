// The Fiscalité's « Marquer déclarée » marks (table tax_declarations, 20261216_tax_declarations.sql),
// shared by the organisation's users and devices. Every member reads them; owners, admins and
// accountants mark and unmark (the database refuses the others). « Remettre à déclarer » deletes the
// mark; marking a deadline that is already marked leaves the first mark as it is.

import { supabase } from '@/lib/supabase';
import type { DeclaredMarks } from '@/lib/tax-calendar';

const MOCK = import.meta.env.VITE_MOCK_AUTH === 'true';

// Demo mode has no database: the marks live in memory, per organisation
const mockMarks = new Map<string, DeclaredMarks>();

export interface TaxDeclarationInput {
  /** The deadline's stable key (tax-calendar.ts), e.g. « tva-2026-11 ». */
  key: string;
  /** The day it was marked declared (YYYY-MM-DD). */
  declaredOn: string;
  /** The amount shown then, in F CFA. */
  amount: number;
  /** The deadline's wording then, e.g. « TVA CA3 — novembre 2026 ». */
  label?: string;
}

/** The organisation's marks, by deadline key. */
export async function fetchTaxDeclarations(orgId: string): Promise<DeclaredMarks> {
  if (MOCK) return { ...(mockMarks.get(orgId) ?? {}) };
  const { data, error } = await supabase
    .from('tax_declarations')
    .select('deadline_key, declared_on, amount')
    .eq('org_id', orgId);
  if (error) throw error;
  const out: DeclaredMarks = {};
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    out[String(r.deadline_key)] = { on: String(r.declared_on).slice(0, 10), amount: Number(r.amount) || 0 };
  }
  return out;
}

/** Marks a deadline declared. Already marked (by someone else meanwhile): the first mark stays. */
export async function markTaxDeclared(orgId: string, mark: TaxDeclarationInput): Promise<void> {
  if (MOCK) {
    const marks = mockMarks.get(orgId) ?? {};
    if (!marks[mark.key]) mockMarks.set(orgId, { ...marks, [mark.key]: { on: mark.declaredOn, amount: mark.amount } });
    return;
  }
  // declared_by and created_at are stamped by the database
  const { error } = await supabase
    .from('tax_declarations')
    .upsert(
      { org_id: orgId, deadline_key: mark.key, declared_on: mark.declaredOn, amount: mark.amount, label: mark.label ?? null },
      { onConflict: 'org_id,deadline_key', ignoreDuplicates: true },
    );
  if (error) throw error;
}

/** « Remettre à déclarer »: takes the mark back (nothing to take back is not an error). */
export async function unmarkTaxDeclared(orgId: string, key: string): Promise<void> {
  if (MOCK) {
    const { [key]: _gone, ...rest } = mockMarks.get(orgId) ?? {};
    void _gone;
    mockMarks.set(orgId, rest);
    return;
  }
  const { error } = await supabase.from('tax_declarations').delete().eq('org_id', orgId).eq('deadline_key', key);
  if (error) throw error;
}
