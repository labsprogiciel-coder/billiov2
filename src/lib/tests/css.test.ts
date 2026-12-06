import { readdirSync, readFileSync } from 'node:fs';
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

// Fonts are self-hosted (@fontsource) and icons drawn by <Icon />: no
// render-blocking third-party stylesheet, no icon webfont.
describe('no third-party fonts or icon webfont', () => {
  const root = new URL('../../../', import.meta.url);

  function filesUnder(dir: URL): URL[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? filesUnder(new URL(`${e.name}/`, dir)) : [new URL(e.name, dir)],
    );
  }

  it('no file under src uses the Tabler webfont classes', () => {
    const self = new URL(import.meta.url).pathname;
    const hits = filesUnder(new URL('src/', root))
      .filter(f => f.pathname !== self)
      .filter(f => readFileSync(f, 'utf8').includes('ti ti-'))
      .map(f => f.pathname);
    expect(hits).toEqual([]);
  });

  it('index.html loads no stylesheet from Google Fonts or jsDelivr', () => {
    const html = readFileSync(new URL('index.html', root), 'utf8');
    expect(html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net/);
  });

  it('src/index.css imports no remote stylesheet', () => {
    const css = readFileSync(new URL('src/index.css', root), 'utf8');
    expect(css).not.toMatch(/@import\s+url\(\s*['"]?https?:/i);
  });
});

// Phase 5.3: no decorative coloured side or top stripes. Active-item indicators (inset box-shadows) stay.
describe('no decorative stripes', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = (css: string, selector: RegExp) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => selector.test(m[1])).map(m => m[2]);

  it('an AI-read value has no left stripe', () => {
    const css = read('../../index.css');
    const decls = rules(css, /\.ai-value\b/);
    expect(decls.length).toBeGreaterThan(0);
    for (const d of decls) expect(d).not.toMatch(/border-left/);
    for (const d of rules(css, /\.vault-field\b/)) expect(d).not.toMatch(/border-left/);
  });

  it('the nav dropdown has no 3px top stripe', () => {
    const decls = rules(read('../../index.css'), /\.tn-menu\b/);
    expect(decls.length).toBeGreaterThan(0);
    for (const d of decls) expect(d).not.toMatch(/border-top\s*:\s*3px/);
  });

  it('the invoice templates draw no accent stripes', () => {
    const css = read('../../pages/InvoiceGeneratorPage.css');
    expect(css).not.toMatch(/border-left\s*:\s*4px\s+solid\s+var\(--acc\)/);
    expect(css).not.toMatch(/border-top\s*:\s*3px\s+solid\s+var\(--acc\)/);
    expect(css).not.toMatch(/border-left\s*:\s*4px\s+solid\s+var\(--sw\)/);
    expect(css).not.toMatch(/border-top\s*:\s*3px\s+solid\s+var\(--sw\)/);
  });

  it('the active nav item keeps its inset indicator', () => {
    expect(read('../../index.css')).toMatch(/\.tn-mi\.on\s*\{[^}]*box-shadow:\s*inset 3px 0 0 var\(--brand\)/);
  });
});
