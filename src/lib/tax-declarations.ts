// « Marquer déclarée » on the Fiscalité page (lot 4): which deadlines the organisation marked
// declared, and when. The marks are kept in the table tax_declarations (src/lib/api/tax-declarations.ts),
// shared by every user and device of the organisation. A change made here is broadcast
// (TAX_DECLARED_EVENT) so the top bar's badge follows at once.
//
// Before the table, the marks were kept in each browser (localStorage, per organisation). The first
// time a user who may post (owner, admin, accountant) loads an organisation's marks, the marks this
// browser still holds and the table does not are sent to it. Best-effort and silent: afterwards the
// browser keeps only the marks whose send failed for a passing reason (offline, refused for now), to
// send them on a later load; the ones the table took, or refused for good (a malformed key), are
// dropped, so a mark someone later takes back (« Remettre à déclarer ») is not sent again from here.
// Accepted limit: a second browser that still holds its own old copy of a mark sends it on its own
// first load, even if the mark was taken back meanwhile on another device. The window is short (each
// browser moves its copy on its first load after the table came) and the mark can be taken back again.

import type { DeclaredMark, DeclaredMarks } from '@/lib/tax-calendar';
import { fetchTaxDeclarations, markTaxDeclared, unmarkTaxDeclared } from '@/lib/api/tax-declarations';

export const TAX_DECLARED_EVENT = 'billio:tax-declared';

/** Where the browser kept the marks before the table (read only to move them over). */
export const legacyStorageKey = (orgId: string) => `billio:tax-declared:${orgId}`;

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** The deadline keys the table accepts (20261216_tax_declarations.sql, tax_declarations_key_format). */
const KEY_FORMAT = /^[A-Za-z0-9-]{1,64}$/;

/** The marks this browser still holds for `orgId`, from before the table; damaged entries are skipped. */
export function legacyMarks(orgId: string): DeclaredMarks {
  if (!orgId) return {};
  try {
    const raw = storage()?.getItem(legacyStorageKey(orgId));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    const out: DeclaredMarks = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const m = v as Partial<DeclaredMark> | null;
      // The table's key format (tax_declarations_key_format): another key would be refused for good
      if (!KEY_FORMAT.test(k)) continue;
      if (m && typeof m.on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.on)) out[k] = { on: m.on, amount: Number(m.amount) || 0 };
    }
    return out;
  } catch {
    return {};
  }
}

function hasLegacy(orgId: string): boolean {
  try { return storage()?.getItem(legacyStorageKey(orgId)) != null; } catch { return false; }
}

// One move at a time per organisation (the page and the top bar load the marks together)
const moving = new Map<string, Promise<DeclaredMarks>>();

/** A refusal that sending again will not change: bad data (22xxx) or a broken constraint (23xxx). */
function refusedForGood(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^2[23]/.test(code);
}

/**
 * Sends the browser's old marks that `kept` (the table's) does not hold. Returns the marks as they now
 * are. Afterwards the browser keeps only those that failed for a passing reason (see the top of this
 * file). Never throws.
 */
async function moveLegacyMarks(orgId: string, kept: DeclaredMarks): Promise<DeclaredMarks> {
  const local = legacyMarks(orgId);
  const missing = Object.entries(local).filter(([key]) => !kept[key]);
  const results = await Promise.allSettled(
    missing.map(([key, m]) => markTaxDeclared(orgId, { key, declaredOn: m.on, amount: m.amount })),
  );
  const now = { ...kept };
  const retry: DeclaredMarks = {};
  results.forEach((r, i) => {
    const [key, mark] = missing[i];
    if (r.status === 'fulfilled') now[key] = mark;
    else if (!refusedForGood(r.reason)) retry[key] = mark;
  });
  try {
    if (Object.keys(retry).length) storage()?.setItem(legacyStorageKey(orgId), JSON.stringify(retry));
    else storage()?.removeItem(legacyStorageKey(orgId));
  } catch { /* storage blocked: tried again next time */ }
  return now;
}

function tell(orgId: string): void {
  try { window.dispatchEvent(new CustomEvent(TAX_DECLARED_EVENT, { detail: { orgId } })); } catch { /* no window (tests) */ }
}

/**
 * The organisation's marks. With `canPost`, the browser's old marks are moved to the table first
 * (see the top of this file). Throws when the marks cannot be read.
 */
export async function loadDeclared(orgId: string, opts: { canPost?: boolean } = {}): Promise<DeclaredMarks> {
  if (!orgId) return {};
  const kept = await fetchTaxDeclarations(orgId);
  if (!opts.canPost || !hasLegacy(orgId)) return kept;
  let move = moving.get(orgId);
  if (!move) {
    move = moveLegacyMarks(orgId, kept).catch(() => kept).finally(() => moving.delete(orgId));
    moving.set(orgId, move);
  }
  const now = await move;
  if (Object.keys(now).length !== Object.keys(kept).length) tell(orgId);
  return now;
}

/** Marks `key` declared on `mark.on`. Throws when the database refuses it. */
export async function markDeclared(orgId: string, key: string, mark: DeclaredMark & { label?: string }): Promise<void> {
  await markTaxDeclared(orgId, { key, declaredOn: mark.on, amount: mark.amount, label: mark.label });
  tell(orgId);
}

/** Takes a mark back (« Remettre à déclarer »). Throws when the database refuses it. */
export async function unmarkDeclared(orgId: string, key: string): Promise<void> {
  await unmarkTaxDeclared(orgId, key);
  tell(orgId);
}
