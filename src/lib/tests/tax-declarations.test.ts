// @vitest-environment jsdom
// « Marquer déclarée » marks (lot 4): kept in the table tax_declarations (the API is faked here), and
// the one-time move of the marks this browser kept before the table.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeclaredMarks } from '@/lib/tax-calendar';

const db = vi.hoisted(() => {
  const rows = new Map<string, Record<string, { on: string; amount: number; label?: string }>>();
  return {
    rows,
    fetch: vi.fn(async (orgId: string) => {
      const out: Record<string, { on: string; amount: number }> = {};
      for (const [k, v] of Object.entries(rows.get(orgId) ?? {})) out[k] = { on: v.on, amount: v.amount };
      return out;
    }),
    mark: vi.fn(async (orgId: string, m: { key: string; declaredOn: string; amount: number; label?: string }) => {
      const marks = rows.get(orgId) ?? {};
      if (!marks[m.key]) rows.set(orgId, { ...marks, [m.key]: { on: m.declaredOn, amount: m.amount, label: m.label } });
    }),
    unmark: vi.fn(async (orgId: string, key: string) => {
      const { [key]: _gone, ...rest } = rows.get(orgId) ?? {};
      void _gone;
      rows.set(orgId, rest);
    }),
  };
});
vi.mock('@/lib/api/tax-declarations', () => ({
  fetchTaxDeclarations: db.fetch, markTaxDeclared: db.mark, unmarkTaxDeclared: db.unmark,
}));

import { legacyMarks, legacyStorageKey, loadDeclared, markDeclared, TAX_DECLARED_EVENT, unmarkDeclared } from '@/lib/tax-declarations';

const OLD = legacyStorageKey('a');
const keepLocally = (marks: Record<string, unknown>) => localStorage.setItem(OLD, JSON.stringify(marks));

beforeEach(() => {
  localStorage.clear();
  db.rows.clear();
  db.fetch.mockClear();
  db.mark.mockClear();
  db.unmark.mockClear();
});

describe('tax declarations', () => {
  it('marks, reads back and takes back, per organisation, and tells the top bar', async () => {
    const heard = vi.fn();
    window.addEventListener(TAX_DECLARED_EVENT, heard);
    await markDeclared('a', 'tva-2026-10', { on: '2026-11-14', amount: 980_000, label: 'TVA CA3 — octobre 2026' });
    expect(db.mark).toHaveBeenCalledWith('a', { key: 'tva-2026-10', declaredOn: '2026-11-14', amount: 980_000, label: 'TVA CA3 — octobre 2026' });
    expect(await loadDeclared('a')).toEqual({ 'tva-2026-10': { on: '2026-11-14', amount: 980_000 } });
    expect(await loadDeclared('b')).toEqual({});
    await unmarkDeclared('a', 'tva-2026-10');
    expect(db.unmark).toHaveBeenCalledWith('a', 'tva-2026-10');
    expect(await loadDeclared('a')).toEqual({});
    expect(heard).toHaveBeenCalledTimes(2);
    window.removeEventListener(TAX_DECLARED_EVENT, heard);
  });

  it('a refused write throws and tells no one; a failed read throws', async () => {
    const heard = vi.fn();
    window.addEventListener(TAX_DECLARED_EVENT, heard);
    db.mark.mockRejectedValueOnce({ code: '42501', message: 'new row violates row-level security policy' });
    await expect(markDeclared('a', 'tva-2026-10', { on: '2026-11-14', amount: 1 })).rejects.toMatchObject({ code: '42501' });
    db.unmark.mockRejectedValueOnce(new Error('offline'));
    await expect(unmarkDeclared('a', 'tva-2026-10')).rejects.toThrow('offline');
    expect(heard).not.toHaveBeenCalled();
    db.fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(loadDeclared('a')).rejects.toThrow('offline');
    window.removeEventListener(TAX_DECLARED_EVENT, heard);
    expect(await loadDeclared('')).toEqual({});
  });
});

describe('moving the marks this browser kept before the table', () => {
  it('a user who may post sends the ones the table lacks, then the browser forgets them', async () => {
    db.rows.set('a', { 'tva-2026-10': { on: '2026-11-15', amount: 7 } });
    keepLocally({ 'tva-2026-10': { on: '2026-11-14', amount: 980_000 }, 'patente-2026': { on: '2026-12-01', amount: 0 } });
    localStorage.setItem(legacyStorageKey('b'), JSON.stringify({ 'is-2026': { on: '2026-12-01', amount: 1 } }));
    const heard = vi.fn();
    window.addEventListener(TAX_DECLARED_EVENT, heard);
    const marks = await loadDeclared('a', { canPost: true });
    window.removeEventListener(TAX_DECLARED_EVENT, heard);
    // The table's mark wins over the browser's copy of the same deadline
    expect(marks).toEqual({ 'tva-2026-10': { on: '2026-11-15', amount: 7 }, 'patente-2026': { on: '2026-12-01', amount: 0 } });
    expect(db.mark).toHaveBeenCalledTimes(1);
    expect(db.mark).toHaveBeenCalledWith('a', { key: 'patente-2026', declaredOn: '2026-12-01', amount: 0 });
    expect(localStorage.getItem(OLD)).toBeNull();
    // Another organisation's copy waits for its own load
    expect(localStorage.getItem(legacyStorageKey('b'))).not.toBeNull();
    expect(heard).toHaveBeenCalledTimes(1);
    // Once: the next load sends nothing
    await loadDeclared('a', { canPost: true });
    expect(db.mark).toHaveBeenCalledTimes(1);
  });

  it('a read-only role sends nothing and leaves the browser’s copy', async () => {
    keepLocally({ 'patente-2026': { on: '2026-12-01', amount: 0 } });
    expect(await loadDeclared('a')).toEqual({});
    expect(await loadDeclared('a', { canPost: false })).toEqual({});
    expect(db.mark).not.toHaveBeenCalled();
    expect(localStorage.getItem(OLD)).not.toBeNull();
  });

  it('silent on failure: what was sent shows, the browser’s copy stays for the next load', async () => {
    keepLocally({ 'patente-2026': { on: '2026-12-01', amount: 0 }, 'is-2026': { on: '2026-12-02', amount: 5 } });
    db.mark.mockImplementationOnce(async () => { throw new Error('offline'); });
    const marks: DeclaredMarks = await loadDeclared('a', { canPost: true });
    expect(Object.keys(marks)).toHaveLength(1);
    expect(localStorage.getItem(OLD)).not.toBeNull();
    // Next load: the one that failed is sent, the other is already in the table
    expect(await loadDeclared('a', { canPost: true })).toEqual({
      'patente-2026': { on: '2026-12-01', amount: 0 }, 'is-2026': { on: '2026-12-02', amount: 5 },
    });
    expect(db.mark).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem(OLD)).toBeNull();
  });

  it('after a partial failure the browser keeps only what failed: a mark taken back is not sent again', async () => {
    keepLocally({ 'patente-2026': { on: '2026-12-01', amount: 0 }, 'is-2026': { on: '2026-12-02', amount: 5 } });
    db.mark.mockImplementationOnce(async () => { throw new Error('offline'); });
    expect(await loadDeclared('a', { canPost: true })).toEqual({ 'is-2026': { on: '2026-12-02', amount: 5 } });
    expect(JSON.parse(localStorage.getItem(OLD)!)).toEqual({ 'patente-2026': { on: '2026-12-01', amount: 0 } });
    // Someone takes back the mark the table did take
    await unmarkDeclared('a', 'is-2026');
    db.mark.mockClear();
    expect(await loadDeclared('a', { canPost: true })).toEqual({ 'patente-2026': { on: '2026-12-01', amount: 0 } });
    expect(db.mark).toHaveBeenCalledTimes(1);
    expect(db.mark).toHaveBeenCalledWith('a', { key: 'patente-2026', declaredOn: '2026-12-01', amount: 0 });
    expect(localStorage.getItem(OLD)).toBeNull();
    expect(await loadDeclared('a', { canPost: true })).toEqual({ 'patente-2026': { on: '2026-12-01', amount: 0 } });
    expect(db.mark).toHaveBeenCalledTimes(1);
  });

  it('a key the table would refuse is never sent, and a refusal for good is not tried again', async () => {
    keepLocally({ 'tva 2026/11': { on: '2026-12-01', amount: 1 }, [`x${'a'.repeat(64)}`]: { on: '2026-12-01', amount: 1 } });
    expect(await loadDeclared('a', { canPost: true })).toEqual({});
    expect(db.mark).not.toHaveBeenCalled();
    expect(localStorage.getItem(OLD)).toBeNull();
    // The database refuses one for good (check constraint), the other for now (offline)
    keepLocally({ 'patente-2026': { on: '2026-12-01', amount: 0 }, 'is-2026': { on: '2026-12-02', amount: 5 } });
    db.mark
      .mockImplementationOnce(async () => { throw { code: '23514', message: 'violates check constraint' }; })
      .mockImplementationOnce(async () => { throw { code: '42501', message: 'row-level security' }; });
    expect(await loadDeclared('a', { canPost: true })).toEqual({});
    expect(db.mark).toHaveBeenCalledTimes(2);
    expect(JSON.parse(localStorage.getItem(OLD)!)).toEqual({ 'is-2026': { on: '2026-12-02', amount: 5 } });
    expect(await loadDeclared('a', { canPost: true })).toEqual({ 'is-2026': { on: '2026-12-02', amount: 5 } });
    expect(db.mark).toHaveBeenCalledTimes(3);
    expect(db.mark).toHaveBeenLastCalledWith('a', { key: 'is-2026', declaredOn: '2026-12-02', amount: 5 });
    expect(localStorage.getItem(OLD)).toBeNull();
  });

  it('the page and the top bar loading together move the marks once', async () => {
    keepLocally({ 'patente-2026': { on: '2026-12-01', amount: 0 } });
    const [x, y] = await Promise.all([loadDeclared('a', { canPost: true }), loadDeclared('a', { canPost: true })]);
    expect(x).toEqual({ 'patente-2026': { on: '2026-12-01', amount: 0 } });
    expect(y).toEqual(x);
    expect(db.mark).toHaveBeenCalledTimes(1);
  });

  it('a damaged or blocked storage holds nothing to move', async () => {
    localStorage.setItem(OLD, '{not json');
    expect(legacyMarks('a')).toEqual({});
    keepLocally({ ok: { on: '2026-11-14', amount: 5 }, bad: { on: 'hier' }, nul: null });
    expect(legacyMarks('a')).toEqual({ ok: { on: '2026-11-14', amount: 5 } });
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(legacyMarks('a')).toEqual({});
    expect(await loadDeclared('a', { canPost: true })).toEqual({});
    expect(db.mark).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(legacyMarks('')).toEqual({});
  });
});
