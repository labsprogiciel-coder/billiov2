import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// A merge once dropped the `}` closing an @media block in index.css, which
// broke the production build (PostCSS "Unclosed block"). Catch it here first.
describe('src/index.css', () => {
  it('has balanced braces', () => {
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    for (const c of css) {
      if (c === '{') depth++;
      if (c === '}') depth--;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });
});

// Phase 3 (motion): users who ask for reduced motion get fades instead of
// slides, and no easing overshoots (a bounce reads as motion even when short).
describe('reduced motion', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

  it.each([
    ['index.css', '../../index.css'],
    ['OnboardingPage.css', '../../pages/OnboardingPage.css'],
  ])('%s has a prefers-reduced-motion: reduce block', (_name, rel) => {
    expect(read(rel)).toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)\s*\{/);
  });

  it('no cubic-bezier in src overshoots (y control point > 1)', () => {
    const srcDir = fileURLToPath(new URL('../../', import.meta.url));
    const files = (readdirSync(srcDir, { recursive: true }) as string[])
      .filter(f => /\.(css|tsx?)$/.test(f) && !/[\\/]tests[\\/]/.test(f));
    const bezier = /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/g;
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), 'utf8');
      for (const m of text.matchAll(bezier)) {
        const [y1, y2] = [Number(m[2]), Number(m[4])];
        if (y1 > 1 || y2 > 1 || y1 < 0 || y2 < 0) offenders.push(`${f}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
