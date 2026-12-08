// « Marquer déclarée » on the Fiscalité page (lot 4): which deadlines the user
// marked declared, and when. No table holds tax returns yet, so the marks are
// kept in this browser (localStorage), per organisation; every read and write
// is guarded so a blocked storage only means « nothing marked ». A change is
// broadcast (TAX_DECLARED_EVENT) so the top bar's badge follows at once.

import type { DeclaredMark, DeclaredMarks } from '@/lib/tax-calendar';

export const TAX_DECLARED_EVENT = 'billio:tax-declared';

const storageKey = (orgId: string) => `billio:tax-declared:${orgId}`;

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

export function loadDeclared(orgId: string): DeclaredMarks {
  if (!orgId) return {};
  try {
    const raw = storage()?.getItem(storageKey(orgId));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    const out: DeclaredMarks = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const m = v as Partial<DeclaredMark> | null;
      if (m && typeof m.on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.on)) out[k] = { on: m.on, amount: Number(m.amount) || 0 };
    }
    return out;
  } catch {
    return {};
  }
}

function save(orgId: string, marks: DeclaredMarks): DeclaredMarks {
  try { storage()?.setItem(storageKey(orgId), JSON.stringify(marks)); } catch { /* storage blocked: kept for this page only */ }
  try { window.dispatchEvent(new CustomEvent(TAX_DECLARED_EVENT, { detail: { orgId } })); } catch { /* no window (tests) */ }
  return marks;
}

/** Marks `key` declared on `mark.on`; the marks now kept. */
export function markDeclared(orgId: string, key: string, mark: DeclaredMark): DeclaredMarks {
  return save(orgId, { ...loadDeclared(orgId), [key]: mark });
}

/** Takes a mark back (« Remettre à déclarer »); the marks now kept. */
export function unmarkDeclared(orgId: string, key: string): DeclaredMarks {
  const { [key]: _gone, ...rest } = loadDeclared(orgId);
  void _gone;
  return save(orgId, rest);
}
