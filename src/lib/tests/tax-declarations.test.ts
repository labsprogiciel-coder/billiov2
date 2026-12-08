// @vitest-environment jsdom
// « Marquer déclarée » marks, kept per organisation in this browser (lot 4).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDeclared, markDeclared, TAX_DECLARED_EVENT, unmarkDeclared } from '@/lib/tax-declarations';

beforeEach(() => localStorage.clear());

describe('tax declarations', () => {
  it('marks, reads back and takes back, per organisation, and tells the top bar', () => {
    const heard = vi.fn();
    window.addEventListener(TAX_DECLARED_EVENT, heard);
    expect(markDeclared('a', 'tva-2026-10', { on: '2026-11-14', amount: 980_000 })).toEqual({ 'tva-2026-10': { on: '2026-11-14', amount: 980_000 } });
    expect(loadDeclared('a')).toEqual({ 'tva-2026-10': { on: '2026-11-14', amount: 980_000 } });
    expect(loadDeclared('b')).toEqual({});
    expect(unmarkDeclared('a', 'tva-2026-10')).toEqual({});
    expect(loadDeclared('a')).toEqual({});
    expect(heard).toHaveBeenCalledTimes(2);
    window.removeEventListener(TAX_DECLARED_EVENT, heard);
  });

  it('a damaged or blocked storage reads as nothing marked', () => {
    localStorage.setItem('billio:tax-declared:a', '{not json');
    expect(loadDeclared('a')).toEqual({});
    localStorage.setItem('billio:tax-declared:a', JSON.stringify({ ok: { on: '2026-11-14', amount: 5 }, bad: { on: 'hier' }, nul: null }));
    expect(loadDeclared('a')).toEqual({ ok: { on: '2026-11-14', amount: 5 } });
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(loadDeclared('a')).toEqual({});
    spy.mockRestore();
    expect(loadDeclared('')).toEqual({});
  });
});
