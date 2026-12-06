import { readdirSync, readFileSync } from 'node:fs';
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
