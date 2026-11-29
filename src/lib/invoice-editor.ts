// The invoice editor (PRO-167): totals and the problems shown on each line. One discount per invoice;
// the VAT is totalled per DGI tax group (PRO-138).

import { taxSummary, type GroupTotal } from '@/lib/tax-groups';
import { calculateServiceWithholding, type ServiceWithholdingScenario } from '@/lib/tax-bf';
import { filledLines } from '@/lib/line-validation';
import type { LineItem } from '@/lib/schemas';

export interface EditorTotals {
  subtotal: number; discount: number; net: number; tax: number; total: number;
  /** The VAT of each tax group used */
  groups: GroupTotal[];
  /** Service withholding the client keeps (Art.207/212), as the PDF prints it; null for none */
  withholding: number | null;
  /** What the client pays: the total less the withholding */
  toPay: number;
}

export function editorTotals(lines: LineItem[], discountPct: number, chargesVat: boolean, scenario?: ServiceWithholdingScenario | null): EditorTotals {
  const { subtotal, discount, net, tax, total, groups } = taxSummary(filledLines(lines), discountPct, chargesVat);
  const withholding = scenario ? calculateServiceWithholding(net, scenario) : null;
  return { subtotal, discount, net, tax, total, groups, withholding, toPay: total - (withholding ?? 0) };
}

/**
 * What is wrong with each line, by line id. Empty lines are ignored (they are
 * not saved). A line worth 0 can be saved in a draft but blocks issuing (PRO-145).
 */
export function lineProblems(lines: LineItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of filledLines(lines)) {
    if (l.desc.trim() === '') out[l.id] = 'Ajoutez une description.';
    else if (!(l.qty > 0)) out[l.id] = 'La quantité doit être supérieure à zéro.';
    else if (l.price < 0) out[l.id] = 'Le prix ne peut pas être négatif.';
    else if (l.qty * l.price <= 0) out[l.id] = 'Montant nul : indiquez un prix.';
  }
  return out;
}

/** Why the draft can't be saved yet, or null. `quote`: `due` is the validity date (PRO-185). */
export function draftProblem(client: string, issued: string, due: string, lines: LineItem[], quote = false): string | null {
  if (!client) return 'Choisissez un client.';
  if (filledLines(lines).length === 0) return 'Ajoutez au moins une ligne.';
  if (filledLines(lines).some(l => l.desc.trim() === '')) return 'Chaque ligne doit avoir une description.';
  if (filledLines(lines).some(l => !(l.qty > 0) || l.price < 0)) return 'Corrigez les lignes signalées.';
  if (due < issued) return quote ? 'La date de validité doit suivre la date du devis.' : 'L’échéance doit suivre la date de facturation.';
  return null;
}

/** Why the invoice can't be issued yet (on top of the draft's checks), or null. */
export function issueProblem(client: string, issued: string, due: string, lines: LineItem[]): string | null {
  const draft = draftProblem(client, issued, due, lines);
  if (draft) return draft;
  if (Object.keys(lineProblems(lines)).length > 0) return 'Une ligne a un montant nul : corrigez-la avant d’émettre.';
  return null;
}

// ── Lines and terms in the editor (PRO-186) ──────────────────────────────────

/** The lines with the one at `from` moved to `to`; unchanged when either is out of range. */
export function moveLine<T>(lines: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= lines.length || to >= lines.length) return lines;
  const out = [...lines];
  const [moved] = out.splice(from, 1);
  out.splice(to, 0, moved);
  return out;
}

/**
 * The lines with a copy of line `id` right after it, under `newId`. The copy names no unit: a
 * serial number is sold once.
 */
export function duplicateLine(lines: LineItem[], id: string, newId: string): LineItem[] {
  const i = lines.findIndex(l => l.id === id);
  if (i < 0) return lines;
  const copy: LineItem = { ...lines[i], id: newId };
  delete copy.serials;
  return [...lines.slice(0, i + 1), copy, ...lines.slice(i + 1)];
}

export type DueShortcut = '+14' | '+30' | 'eom';
export const DUE_SHORTCUTS: readonly { key: DueShortcut; label: string; hint: string }[] = [
  { key: '+14', label: '+14 j', hint: '14 jours après la date du document' },
  { key: '+30', label: '+30 j', hint: '30 jours après la date du document' },
  { key: 'eom', label: 'Fin de mois', hint: 'Dernier jour du mois du document' },
];

/** The date a shortcut gives, counted from the document's date (ISO days, no time zone). */
export function dueFrom(issued: string, shortcut: DueShortcut): string {
  const [y, m, d] = issued.split('-').map(Number);
  if (!y || !m || !d) return issued;
  const date = shortcut === 'eom'
    ? new Date(Date.UTC(y, m, 0))
    : new Date(Date.UTC(y, m - 1, d + (shortcut === '+14' ? 14 : 30)));
  return date.toISOString().slice(0, 10);
}

/** A document's payment and delivery terms: its own, else the organisation's, else the usual ones. */
export function documentTerms(
  doc: { paymentTerms?: string; deliveryTerms?: string } | null | undefined,
  org: { paymentTerms?: string; deliveryTerms?: string },
): { payment: string; delivery: string } {
  return {
    payment: doc?.paymentTerms?.trim() || org.paymentTerms || 'Net 14 jours',
    delivery: doc?.deliveryTerms?.trim() || org.deliveryTerms || 'À convenir',
  };
}
