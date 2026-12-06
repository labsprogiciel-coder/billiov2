import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefersReducedMotion } from '../motion';

describe('prefersReducedMotion', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('is false outside a browser', () => {
    expect(prefersReducedMotion()).toBe(false);
  });

  it.each([true, false])('follows the reduced-motion media query (%s)', matches => {
    const matchMedia = vi.fn((q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' && matches }));
    vi.stubGlobal('window', { matchMedia });
    expect(prefersReducedMotion()).toBe(matches);
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
  });
});
