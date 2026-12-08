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

// Phase 5.4 (type scale): the validated scale lives in :root, and the auth
// screens size their text with it. Icon glyphs keep px sizes.
describe('type scale', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rootBlock = css.match(/^:root\s*\{([^}]*)\}/)?.[1] ?? '';

  it.each([
    ['--fs-2xs', '11px'], ['--fs-xs', '12px'], ['--fs-sm', '13px'], ['--fs-md', '14px'],
    ['--fs-lg', '16px'], ['--fs-xl', '20px'], ['--fs-2xl', '25px'],
  ])('%s is %s in :root', (name, value) => {
    expect(rootBlock).toMatch(new RegExp(`${name}:\\s*${value}\\s*;`));
  });

  // Rules of the auth area (sign-in, sign-up, reset, invitation).
  const AUTH = [
    '.brand-logo .name', '.brand-logo .tag', '.brand-sample p', '.brand-legal', '.brand-head h2', '.brand-head p',
    '.bf', '.mini-invoice .mi-top', '.mini-invoice .mi-sub', '.mini-invoice .mi-amt',
    '.fp-eyebrow', '.fp-title', '.fp-sub', '.field-label', '.input', '.checkbox', '.link', '.submit-btn',
    '.auth-error', '.auth-success', '.field-err', '.fp-foot', '.fp-terms',
  ];
  // Icon glyphs (not text): sized in px on purpose.
  const ICONS = ['.bf .ck', '.mini-invoice .dot', '.input-wrap > .lead', '.pw-toggle', '.submit-btn i'];

  const ruleBody = (sel: string) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
    return css.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`))?.[1];
  };

  it.each(AUTH)('%s uses a --fs-* token', sel => {
    const body = ruleBody(sel);
    expect(body, `rule ${sel} not found`).toBeDefined();
    expect(body).toMatch(/font-size:\s*var\(--fs-(2xs|xs|sm|md|lg|xl|2xl)\)/);
  });

  it.each(ICONS)('%s (icon) is still found', sel => {
    expect(ruleBody(sel)).toMatch(/font-size:\s*\d+px/);
  });

  // Whole auth range, from the .brand-logo rule to the Dashboard section:
  // every font-size is a token, except the icon rules above. Catches new
  // rules, combined selectors and media queries the lists above miss.
  it('every font-size in the auth range is a token or an icon exception', () => {
    const raw = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
    const start = raw.search(/\n\.brand-logo\s*\{/);
    const end = raw.indexOf('/* ─── Dashboard');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const slice = raw.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '');
    const offenders: string[] = [];
    let found = 0;
    for (const [, selector, body] of slice.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = selector.trim().replace(/\s+/g, ' ');
      for (const [, value] of body.matchAll(/font-size:\s*([^;]+)/g)) {
        found++;
        const v = value.trim();
        if (/^var\(--fs-(2xs|xs|sm|md|lg|xl|2xl)\)$/.test(v)) continue;
        if (ICONS.includes(sel)) continue;
        offenders.push(`${sel}: ${v}`);
      }
    }
    expect(found).toBeGreaterThanOrEqual(AUTH.length);
    expect(offenders).toEqual([]);
  });
});

// Phase 5.4, second area: the navigation (TopNav, its menus and account menu,
// MoreMenu, the command box and palette) sizes its text with the scale too.
// Its icons are SVGs sized by the Icon `size` prop, so no px exception here.
describe('type scale — navigation', () => {
  const raw = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const TOKEN = /^var\(--fs-(2xs|xs|sm|md|lg|xl|2xl)\)$/;

  const NAV = [
    '.tn-name', '.tn-link', '.tn-count', '.tn-group-title', '.tn-mi-label', '.tn-mi-hint', '.tn-who small', '.tn-avatar',
    '.nav-plan-badge', '.dt-mi', '.dt-status',
    '.tn-cmd', '.tn-cmd kbd', '.cmd-input input', '.cmd-panel kbd', '.cmd-group', '.cmd-title', '.cmd-detail',
    '.cmd-amount', '.cmd-amount small', '.cmd-empty', '.cmd-foot',
  ];

  const ruleBody = (sel: string) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
    return css.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`))?.[1];
  };

  it.each(NAV)('%s uses a --fs-* token', sel => {
    const body = ruleBody(sel);
    expect(body, `rule ${sel} not found`).toBeDefined();
    expect(body).toMatch(/font-size:\s*var\(--fs-(2xs|xs|sm|md|lg|xl|2xl)\)/);
  });

  // Every font-size inside the nav sections (top bar, command box) and the
  // nav rules kept elsewhere (plan badge, MoreMenu's .dt-menu, the palette's
  // StatusPill .dt-status) is a token.
  const sliceBetween = (from: string, to: string) => {
    const start = raw.indexOf(from);
    const end = raw.indexOf(to, start);
    expect(start, from).toBeGreaterThan(-1);
    expect(end, to).toBeGreaterThan(start);
    return raw.slice(start, end);
  };
  it('every font-size in the navigation rules is a token', () => {
    const slices = [
      sliceBetween('/* ── ERP top bar', '/* ── Shared dense table'),
      sliceBetween('/* ── Command box', '/* ── « Responsable »'),
      sliceBetween('/* ── Plan gating badges', '/* Higher contrast'),
    ].map(s => s.replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
    const menuRules = [...css.matchAll(/\n(\.dt-menu[^{]*|\.dt-mi[^{]*|\.dt-status[^{]*)\{([^}]*)\}/g)].map(m => `${m[1]}{${m[2]}}`).join('\n');
    const offenders: string[] = [];
    let found = 0;
    for (const [, selector, body] of `${slices}\n${menuRules}`.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const [, value] of body.matchAll(/font-size:\s*([^;]+)/g)) {
        found++;
        if (!TOKEN.test(value.trim())) offenders.push(`${selector.trim().replace(/\s+/g, ' ')}: ${value.trim()}`);
      }
    }
    expect(found).toBeGreaterThanOrEqual(NAV.length);
    expect(offenders).toEqual([]);
  });

  it.each(['TopNav', 'MoreMenu', 'CommandBox'])('inline fontSize in %s.tsx is a token', name => {
    const src = readFileSync(new URL(`../../components/${name}.tsx`, import.meta.url), 'utf8');
    const values = [...src.matchAll(/fontSize:\s*([^,}\n]+)/g)].map(m => m[1].trim());
    expect(values.filter(v => !/^['"`]var\(--fs-(2xs|xs|sm|md|lg|xl|2xl)\)['"`]$/.test(v))).toEqual([]);
  });
});

// Phase 5.4, third area: the tables. The shared dense table (DataTable), the
// sales, contacts, catalogue, stock, admin and Coffre tables, the accounting
// tables (journals, ledger, trial balance, chart of accounts, fixed assets,
// statements, tax) size their text with the scale. Header cells are --fs-2xs
// in the secondary text colour, body cells --fs-sm.
describe('type scale — tables', () => {
  const raw = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const TOKEN = /^var\(--fs-(2xs|xs|sm|md|lg|xl|2xl)\)$/;

  const ruleBody = (sel: string) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&');
    return css.match(new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`))?.[1];
  };
  const fontSizeOf = (sel: string) => ruleBody(sel)?.match(/font-size:\s*([^;]+);/)?.[1].trim();

  // Key rules: [selector, expected token].
  const TABLE: [string, string][] = [
    // Shared dense table and its toolbar, footer and figures strip
    ['.dt-table', 'sm'], ['.dt-table th', '2xs'], ['.dt-switch button', 'sm'], ['.dt-chip', 'sm'], ['.dt-chip-ct', '2xs'],
    ['.dt-search input', 'sm'], ['.dt-link', 'sm'], ['.dt-foot', 'sm'], ['.dt-pager button', 'sm'],
    ['.dt-select', 'sm'], ['.dt-select select, .owner-assign select', 'sm'], ['.owner-assign', 'sm'],
    ['.dt-strip dt', 'xs'], ['.dt-strip-value', 'xl'], ['.dt-strip-value small', 'xs'], ['.dt-strip-note', 'xs'],
    // Cell content: sales, contacts, catalogue
    ['.dt-warn', 'xs'], ['.dt-sub', 'xs'], ['.dt-credit-of', 'xs'], ['.dt-strip-text', 'lg'], ['.cl-cell small', 'xs'], ['.dt-tag', '2xs'],
    // Accounting tables, their toolbars, badges and banners
    ['.period-pill', 'sm'], ['.acc-search input', 'sm'], ['.chip-f', 'sm'], ['.chip-f .cnt', '2xs'], ['.acc-pill', '2xs'],
    ['.cls-tag', '2xs'], ['.jchip', '2xs'], ['.tie-banner', 'sm'], ['.balance-banner', 'sm'], ['.tbl-empty', 'sm'],
    ['.jr-row', 'sm'], ['.jr-th', '2xs'], ['.jr-label small', 'xs'], ['.jr-act', 'xs'], ['.jr-foot', 'sm'],
    ['.ec-lines', 'sm'], ['.ec-lines th', '2xs'], ['.ec-n', 'xs'], ['.ec-warn', 'xs'],
    // Online payments received, reconciliation, stock, platform admin, the Coffre
    ['.incoming-head h2', 'md'], ['.incoming-sub', 'xs'], ['.incoming-table', 'sm'], ['.incoming-table th', '2xs'],
    ['.incoming-ref, .incoming-detail', '2xs'], ['.op-badge', '2xs'], ['.reco-btn', 'xs'],
    ['.stk-empty', 'sm'], ['.stk-sn', 'sm'], ['.iv-stock', 'sm'], ['.iv-stock th', '2xs'], ['.iv-stock-alert', 'xs'],
    ['.iv-lines', 'xs'], ['.iv-lines th', '2xs'],
    // Invoice page header and rail (InvoiceDetail board)
    ['.iv-card-head .dt-linkcell', 'xs'], ['.iv-rows', 'sm'], ['.iv-note', 'xs'], ['.iv-activity', 'xs'],
    ['.adm-table', 'sm'], ['.adm-table th', '2xs'],
    ['.vault-drop-text', 'sm'], ['.vault-drop-hint', 'xs'], ['.vault-drop-queue', 'xs'], ['.vault-doc-sub', 'xs'], ['.vault-client-filter', 'sm'],
  ];

  it.each(TABLE)('%s uses --fs-%s', (sel, token) => {
    expect(ruleBody(sel), `rule ${sel} not found`).toBeDefined();
    expect(fontSizeOf(sel)).toBe(`var(--fs-${token})`);
  });

  // The validated mockup: header cells read in the secondary text colour.
  it.each(['.dt-table th', '.jr-th', '.ec-lines th', '.incoming-table th', '.adm-table th', '.iv-stock th', '.iv-lines th'])('%s is in the secondary text colour', sel => {
    expect(ruleBody(sel)).toMatch(/(?:^|;)\s*color:\s*var\(--color-text-secondary\)/);
  });

  // Invoice page: the title, the subtitle and the rail values stay on one line
  // (no-wrap rule); a value too long for the rail is cut with « … ».
  it.each(['.iv-title', '.iv-sub', '.iv-sub > span', '.iv-rows dd'])('%s never wraps', sel => {
    const body = ruleBody(sel);
    expect(body, `rule ${sel} not found`).toBeDefined();
    expect(body).toMatch(/white-space:\s*nowrap/);
    expect(body).not.toMatch(/flex-wrap:\s*wrap|overflow-wrap:\s*anywhere/);
  });
  it.each(['.iv-title', '.iv-sub > span', '.iv-rows dd'])('%s ends a cut value with an ellipsis', sel => {
    expect(ruleBody(sel)).toMatch(/text-overflow:\s*ellipsis/);
  });

  // Whole table sections: every font-size there is a token. Catches new rules
  // and media queries the list above misses. No icon exception is needed.
  const sliceBetween = (from: string, to: string) => {
    const start = raw.indexOf(from);
    const end = raw.indexOf(to, start);
    expect(start, from).toBeGreaterThan(-1);
    expect(end, to).toBeGreaterThan(start);
    return raw.slice(start, end);
  };
  it('every font-size in the table sections is a token', () => {
    const slices = [
      sliceBetween('/* ── Shared dense table', '/* ── Command box'),
      sliceBetween('/* ── Catalogue table', '/* Change of « Responsable »'),
      sliceBetween('/* Journaux (PRO-180)', '/* Nouvelle écriture'),
      sliceBetween('/* ── Reçus en ligne', '/* Stock (PRO-247)'),
    ].map(s => s.replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
    const offenders: string[] = [];
    let found = 0;
    for (const [, selector, body] of slices.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const [, value] of body.matchAll(/font-size:\s*([^;]+)/g)) {
        found++;
        if (!TOKEN.test(value.trim())) offenders.push(`${selector.trim().replace(/\s+/g, ' ')}: ${value.trim()}`);
      }
    }
    expect(found).toBeGreaterThanOrEqual(20);
    expect(offenders).toEqual([]);
  });

  // Inline styles of the accounting tables. A few drawer headers, summary
  // cards and modal texts are not table text: they wait for the cards phase
  // and are listed here by their raw value, in file order.
  const NOT_TABLE: Record<string, string[]> = {
    JournalsPage: [],
    FinancialStatementsPage: [],
    TaxPage: [],
    TrialBalancePage: ['12', '17', '12', '10'],
    ChartOfAccountsPage: ['12', '18', '12', '10', '10.5', '19', '10.5', '14', '10.5', '22', '16', '12'],
    FixedAssetsPage: ['12.5', '11', '17', '12', '10.5', '14', '10.5', '22', '13', '11.5'],
  };
  it.each(Object.keys(NOT_TABLE))('inline fontSize in accounting/%s.tsx is a token outside the listed exceptions', name => {
    const src = readFileSync(new URL(`../../pages/accounting/${name}.tsx`, import.meta.url), 'utf8');
    const values = [...src.matchAll(/fontSize:\s*([^,}\n]+)/g)].map(m => m[1].trim());
    expect(values.filter(v => !/^['"`]var\(--fs-(2xs|xs|sm|md|lg|xl|2xl)\)['"`]$/.test(v))).toEqual(NOT_TABLE[name]);
  });
});

// Phase 5.1: one colour per status role. The tokens live in the first :root;
// the near-identical greens, reds and ambers they replaced must not come back
// as raw hexes. Amounts keep --pos/--neg, payment methods --pm-*, charts
// --c1..--c9: those hexes may stay in their token definitions only.
describe('status colour tokens', () => {
  const srcDir = fileURLToPath(new URL('../../', import.meta.url));
  const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = stripComments(readFileSync(join(srcDir, 'index.css'), 'utf8'));
  const rootBlock = css.match(/^:root\s*\{([^}]*)\}/)?.[1] ?? '';

  const TOKENS: [string, string][] = [
    ['--status-paid', '#1E6B3A'], ['--status-paid-tint', '#E7F6EC'], ['--status-paid-border', '#BFE3B5'],
    ['--status-late', '#B42318'], ['--status-late-tint', '#FDECEA'], ['--status-late-border', '#E3B4B4'],
    ['--status-partial', '#92400E'], ['--status-partial-tint', '#FEF3C7'], ['--status-partial-border', '#FDE68A'],
    ['--status-wait', '#1A5C9E'], ['--status-wait-tint', '#E5EEF8'],
    ['--status-draft', '#606C7E'],
  ];

  it.each(TOKENS)('%s is %s in the first :root', (name, value) => {
    expect(rootBlock).toMatch(new RegExp(`${name}:\\s*${value}\\s*;`, 'i'));
  });

  it('--chart-1 follows the brand and feeds --chart-bar', () => {
    expect(rootBlock).toMatch(/--chart-1:\s*var\(--brand\)\s*;/);
    expect(css).toMatch(/--chart-bar:\s*var\(--chart-1\)\s*;/);
  });

  it('status tokens are not redefined with the same value elsewhere', () => {
    const rest = css.replace(/^:root\s*\{[^}]*\}/, '');
    const dupes = TOKENS.filter(([n, v]) => new RegExp(`${n}:\\s*${v}\\s*;`, 'i').test(rest)).map(([n]) => n);
    expect(dupes).toEqual([]);
  });

  // Hexes merged into a token, plus the token values themselves (to be used
  // through var(), not copied).
  const MERGED = [
    // green
    '276C2B', '3B6D11', '1E6B40', '2C6E0E', '226B2A', '166534', 'E7F3E2', 'EAF3DE', 'E7F4EC', 'F0FDF4', 'BBF7D0', 'B8DFAD',
    // red
    'A32D2D', '8A1C12', 'C0392B', '7A1F1F', 'FCEBEB', 'FDE8E8', 'FDECEC', 'FCEBE9', 'F0D4D4', 'F5C6C6',
    // amber
    '92580A', '8A5207', '8A4A07', '8A5A12', '8A5A00', 'B45309', 'B54708',
    'FAEEDA', 'FDF1E3', 'FDF0E1', 'FCEFE0', 'FCF3E8', 'FEF3E2', 'FFF4DB', 'F0D9B5', '95590A',
    // blue KPI background, violet IUTS tile
    'E9F0FA', '6B21A8', 'F3E8FF',
    // canonical values
    '1E6B3A', 'E7F6EC', 'BFE3B5', 'B42318', 'FDECEA', 'E3B4B4', '92400E', 'FEF3C7',
  ];
  // react-pdf cannot read CSS variables: PDF files keep their hexes.
  const isPdf = (f: string) => /pdf/i.test(f);

  // CSS files that use status colours in app chrome. InvoiceGeneratorPage.css
  // is scanned too: only its invoice-template blocks keep their own palette.
  const CSS_FILES = ['index.css', 'pages/OnboardingPage.css', 'pages/InvoiceGeneratorPage.css'];
  const scanned = () => {
    const files = (readdirSync(srcDir, { recursive: true }) as string[])
      .map(f => f.replace(/\\/g, '/'))
      .filter(f => (CSS_FILES.includes(f) || f.endsWith('.tsx'))
        && !f.includes('/tests/') && !isPdf(f));
    return files.map(f => [f, readFileSync(join(srcDir, f), 'utf8')] as const);
  };

  // A merged hex may only appear as a custom-property definition inside a
  // token block: the global :root / v2 theme (--pos, --pm-cash, --c5, ...) or
  // an invoice template's own palette (.inv[data-tpl="..."] { --acc: ... }).
  // Anywhere else, including a local `--x: #hex` in a rule or in TSX, fails.
  const TOKEN_BLOCK = /^(?::root|html\[data-ui="v2"\]|\.inv\[data-tpl="[\w-]+"\])$/;
  const selectorAt = (css: string, pos: number) => {
    const open = css.lastIndexOf('{', pos);
    if (open < 0 || css.lastIndexOf('}', pos) > open) return null;
    const start = Math.max(css.lastIndexOf('}', open), css.lastIndexOf(';', open), css.lastIndexOf('{', open - 1)) + 1;
    return css.slice(start, open).trim();
  };

  const offendersIn = (file: string, text: string) => {
    const isCss = file.endsWith('.css');
    // Keep line numbers stable: blank out comments instead of removing them.
    const body = isCss ? text.replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n]/g, ' ')) : text;
    const hex = new RegExp(`(--[\\w-]+:\\s*)?#(${MERGED.join('|')})(?![0-9a-f])`, 'gi');
    const out: string[] = [];
    for (const m of body.matchAll(hex)) {
      if (isCss && m[1]) {
        const sel = selectorAt(body, m.index!);
        if (sel && sel.split(',').every(s => TOKEN_BLOCK.test(s.trim()))) continue;
      }
      const line = body.slice(0, m.index).split('\n').length;
      out.push(`${file}:${line}: #${m[2]}`);
    }
    return out;
  };

  it('scans index.css, the edited page CSS and the app TSX files', () => {
    const names = scanned().map(([f]) => f);
    expect(names).toEqual(expect.arrayContaining([...CSS_FILES, 'pages/accounting/TaxPage.tsx']));
    expect(names).not.toContain('components/InvoicePDF.tsx');
  });

  it('no merged status hex is left outside token definitions', () => {
    expect(scanned().flatMap(([f, t]) => offendersIn(f, t))).toEqual([]);
  });

  it('the check catches a reintroduced hex', () => {
    expect(offendersIn('x.tsx', "style={{ color: '#A32D2D' }}")).toHaveLength(1);
    expect(offendersIn('x.css', '.s-paid { background: #eaf3de; color: #3B6D11; }')).toHaveLength(2);
    // local custom properties are not token definitions
    expect(offendersIn('x.css', '.foo { --x: #A32D2D; }')).toHaveLength(1);
    expect(offendersIn('x.css', ':root { --a: 1px; }\n.foo { color: red; --x: #A32D2D; }')).toHaveLength(1);
    expect(offendersIn('x.tsx', "style={{ '--x': '#A32D2D' }}")).toHaveLength(1);
    expect(offendersIn('x.tsx', 'style={{ --x: #A32D2D }}')).toHaveLength(1);
    // token blocks are allowed
    expect(offendersIn('x.css', ':root { --pos: #276C2B; }')).toEqual([]);
    expect(offendersIn('x.css', '/* c */\nhtml[data-ui="v2"] {\n  --neg: #A32D2D;\n}')).toEqual([]);
    expect(offendersIn('x.css', '.inv[data-tpl="moderne"] { --acc: #8A5207; }')).toEqual([]);
    // InvoiceGeneratorPage.css app chrome is checked
    expect(offendersIn('pages/InvoiceGeneratorPage.css', '.li-del:hover { color: #C0392B; background: #FCEBE9; }')).toHaveLength(2);
  });

  it('high-contrast mode darkens draft pills as much as secondary text', () => {
    const blocks = [...css.matchAll(/@media \(prefers-contrast: more\)\s*\{([\s\S]*?\n)\}/g)].map(m => m[1]);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const b of blocks) {
      const sec = b.match(/--color-text-secondary:\s*(#[0-9a-f]{6})/i)?.[1];
      expect(b).toMatch(new RegExp(`--status-draft:\\s*${sec};`, 'i'));
    }
  });

  it.each([
    ['--status-paid', '--status-paid-tint'], ['--status-late', '--status-late-tint'],
    ['--status-partial', '--status-partial-tint'], ['--status-wait', '--status-wait-tint'],
  ])('%s on %s is >= 4.5:1', (fg, bg) => {
    const value = (n: string) => TOKENS.find(([t]) => t === n)![1];
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [hi, lo] = [lum(value(fg)), lum(value(bg))].sort((a, b) => b - a);
    expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});

// The v2 look named "Source Sans 3" for months without loading it, so every
// screen fell back to Segoe UI / Helvetica. Each family that --font-sans names
// first must be imported from @fontsource in main.tsx, in every weight in use.
describe('UI fonts are loaded', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../../main.tsx', import.meta.url), 'utf8');
  const families = [...new Set([...css.matchAll(/--font-sans:\s*"([^"]+)"/g)].map(m => m[1]))];

  it('finds the --font-sans families', () => {
    expect(families).toEqual(expect.arrayContaining(['Plus Jakarta Sans', 'Source Sans 3']));
  });

  it.each(families)('%s is imported in 400–800 and 400 italic', family => {
    const slug = family.toLowerCase().replace(/\s+/g, '-');
    for (const file of ['400', '500', '600', '700', '800', '400-italic']) {
      expect(main).toContain(`import '@fontsource/${slug}/${file}.css'`);
    }
  });
});

// One --status-* token per role (board « Couleurs de statut »): the quote paper's pills use
// the tone the list gives each status (QUOTE_STATUS), never --brand or a chart colour.
describe('quote status pills', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  const rule = (cls: string) => css.match(new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

  it.each([
    ['sq-sent', 'wait'],
    ['sq-accepted', 'paid'],
    ['sq-invoiced', 'paid'],
    ['sq-declined', 'late'],
    ['sq-expired', 'partial'],
  ])('.%s uses --status-%s and its tint', (cls, tone) => {
    expect(rule(cls)).toContain(`var(--status-${tone}-tint)`);
    expect(rule(cls)).toContain(`color: var(--status-${tone})`);
    expect(rule(cls)).not.toMatch(/--brand|--c\d/);
  });
});
