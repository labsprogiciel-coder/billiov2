import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import DataTable, { SummaryStrip } from '@/components/DataTable';
import {
  applyTableQuery, filterCounts, groupRows, normalizeSearch, paginate, paginateGroups, pagerItems, REST_GROUP, type TableQuery,
} from '@/lib/data-table';

interface Row { id: string; client: string; status: 'paid' | 'late' | 'draft'; owner: string }
const rows: Row[] = [
  { id: 'FACT-2026-0031', client: 'Kossi BTP', status: 'late', owner: 'AK' },
  { id: 'FACT-2026-0034', client: 'Sahel Distribution', status: 'paid', owner: 'FS' },
  { id: 'FACT-2026-0035', client: 'Wend-Panga Hôtel', status: 'late', owner: 'IT' },
  { id: 'BR-1', client: 'Faso Tech Services', status: 'draft', owner: 'FS' },
];
const filters = [
  { key: 'late', label: 'En retard', match: (r: Row) => r.status === 'late' },
  { key: 'paid', label: 'Payées', match: (r: Row) => r.status === 'paid' },
];
const q = (over: Partial<TableQuery<Row>> = {}): TableQuery<Row> => ({
  filter: 'all', filters, query: '', searchText: r => `${r.id} ${r.client}`, mineOnly: false, isMine: r => r.owner === 'FS', ...over,
});

describe('applyTableQuery', () => {
  it('filters by status, search and « Mes … »', () => {
    expect(applyTableQuery(rows, q()).length).toBe(4);
    expect(applyTableQuery(rows, q({ filter: 'late' })).map(r => r.id)).toEqual(['FACT-2026-0031', 'FACT-2026-0035']);
    expect(applyTableQuery(rows, q({ query: 'hotel' })).map(r => r.id)).toEqual(['FACT-2026-0035']);
    expect(applyTableQuery(rows, q({ query: 'fact 0034' })).map(r => r.id)).toEqual(['FACT-2026-0034']);
    expect(applyTableQuery(rows, q({ mineOnly: true })).map(r => r.id)).toEqual(['FACT-2026-0034', 'BR-1']);
    expect(applyTableQuery(rows, q({ filter: 'nope' })).length).toBe(4);
  });

  it('counts each filter within the current switch and search', () => {
    expect(filterCounts(rows, q())).toEqual({ all: 4, late: 2, paid: 1 });
    expect(filterCounts(rows, q({ mineOnly: true }))).toEqual({ all: 2, late: 0, paid: 1 });
  });

  it('ignores accents, case and extra spaces', () => {
    expect(normalizeSearch('  Échéance   Hôtel ')).toBe('echeance hotel');
  });
});

describe('paginate', () => {
  const many = Array.from({ length: 53 }, (_, i) => i);
  it('slices and clamps', () => {
    expect(paginate(many, 1, 25)).toMatchObject({ page: 1, pageCount: 3, from: 1, to: 25, total: 53 });
    expect(paginate(many, 3, 25)).toMatchObject({ page: 3, from: 51, to: 53 });
    expect(paginate(many, 9, 25).page).toBe(3);
    expect(paginate([], 1, 25)).toMatchObject({ page: 1, pageCount: 1, from: 0, to: 0 });
  });
  it('shows first, last and neighbours with gaps', () => {
    expect(pagerItems(1, 3)).toEqual([1, 2, 3]);
    expect(pagerItems(5, 10)).toEqual([1, null, 4, 5, 6, null, 10]);
    expect(pagerItems(1, 1)).toEqual([1]);
  });
});

describe('<DataTable>', () => {
  const html = renderToStaticMarkup(createElement(DataTable<Row>, {
    caption: 'Factures', rows, rowKey: r => r.id, rowLabel: r => r.id, noun: { one: 'facture', many: 'factures' },
    columns: [
      { key: 'id', header: 'N°', cell: r => r.id },
      { key: 'client', header: 'Client', cell: r => r.client },
      { key: 'owner', header: 'Responsable', cell: r => r.owner, hidden: true },
    ],
    filters, search: { placeholder: 'N°, client ou objet…', text: r => `${r.id} ${r.client}` },
    mine: { label: 'Mes factures', isMine: r => r.owner === 'FS' },
    selectable: true, onRowClick: () => {}, rowActions: () => [{ label: 'Télécharger le PDF', onSelect: () => {} }],
  }));

  it('is a real table with a caption, filter counts and labelled controls', () => {
    expect(html).toContain('<caption');
    expect(html).toContain('>Factures</caption>');
    expect(html).toMatch(/En retard <span class="dt-chip-ct">\(2\)<\/span>/);
    expect(html).toContain('aria-label="Sélectionner FACT-2026-0031"');
    expect(html).toContain('aria-label="Actions pour FACT-2026-0031"');
    expect(html).toContain('aria-label="Ouvrir FACT-2026-0031"');
    expect(html).toContain('4 factures');
  });

  it('leaves out hidden columns', () => {
    expect(html).not.toContain('Responsable');
  });

  it('renders the summary strip as a description list', () => {
    const strip = renderToStaticMarkup(createElement(SummaryStrip, { items: [{ label: 'En retard', value: '1 648 800', unit: 'FCFA', note: '3 factures', tone: 'late' }] }));
    expect(strip).toContain('<dt>En retard</dt>');
    expect(strip).toContain('dt-strip-note late');
  });
});

describe('groupRows', () => {
  const groups = [
    { key: 'late', match: (r: Row) => r.status === 'late' },
    { key: 'paid', match: (r: Row) => r.status === 'paid' },
    { key: 'never', match: () => false },
  ];
  it('orders rows by group, keeps their order inside, puts the rest last and drops empty groups', () => {
    expect(groupRows(rows, groups).map(g => [g.key, g.rows.map(r => r.id)])).toEqual([
      ['late', ['FACT-2026-0031', 'FACT-2026-0035']],
      ['paid', ['FACT-2026-0034']],
      [REST_GROUP, ['BR-1']],
    ]);
  });
  it('puts a row in the first group it matches', () => {
    const both = [{ key: 'a', match: () => true }, { key: 'b', match: () => true }];
    expect(groupRows(rows, both).map(g => [g.key, g.rows.length])).toEqual([['a', 4]]);
  });
});

describe('paginateGroups', () => {
  const g = (key: string, n: number) => ({ key, rows: Array.from({ length: n }, (_, i) => `${key}${i + 1}`) });
  const layout = (items: ReturnType<typeof paginateGroups<string>>['items']) =>
    items.map(it => (it.kind === 'header' ? `[${it.group}${it.continued ? '+' : ''}]` : it.row));
  const open = () => false;

  it('pages rows in group order, headers not counted, and repeats a cut group header', () => {
    const grouped = [g('a', 3), g('b', 3)];
    const p1 = paginateGroups(grouped, open, 1, 4);
    expect(layout(p1.items)).toEqual(['[a]', 'a1', 'a2', 'a3', '[b]', 'b1']);
    expect(p1).toMatchObject({ page: 1, pageCount: 2, from: 1, to: 4, total: 6 });
    expect(p1.rows).toEqual(['a1', 'a2', 'a3', 'b1']);
    expect(layout(paginateGroups(grouped, open, 2, 4).items)).toEqual(['[b+]', 'b2', 'b3']);
  });

  it('a collapsed group shows only its header, on the page of the row before it', () => {
    const grouped = [g('a', 3), g('done', 5), g('c', 2)];
    const shut = (k: string) => k === 'done';
    const p1 = paginateGroups(grouped, shut, 1, 3);
    expect(layout(p1.items)).toEqual(['[a]', 'a1', 'a2', 'a3', '[done]']);
    expect(p1).toMatchObject({ pageCount: 2, total: 5 });
    expect(layout(paginateGroups(grouped, shut, 2, 3).items)).toEqual(['[c]', 'c1', 'c2']);
  });

  it('a collapsed group first, or every group collapsed, sits on page 1', () => {
    expect(layout(paginateGroups([g('done', 2), g('a', 1)], k => k === 'done', 1, 25).items)).toEqual(['[done]', '[a]', 'a1']);
    const all = paginateGroups([g('a', 2), g('b', 2)], () => true, 1, 25);
    expect(layout(all.items)).toEqual(['[a]', '[b]']);
    expect(all).toMatchObject({ page: 1, pageCount: 1, total: 0, from: 0 });
  });

  it('clamps the page like paginate', () => {
    expect(paginateGroups([g('a', 2)], open, 9, 25).page).toBe(1);
  });
});

describe('<DataTable> with groups', () => {
  const render = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(DataTable<Row>, {
    caption: 'Factures', rows, rowKey: r => r.id, rowLabel: r => r.id, noun: { one: 'facture', many: 'factures' },
    columns: [{ key: 'id', header: 'N°', cell: r => r.id }, { key: 'client', header: 'Client', cell: r => r.client }],
    selectable: true,
    groups: [
      { key: 'late', label: 'En retard', match: r => r.status === 'late', summary: rs => `${rs.length} factures` },
      { key: 'paid', label: 'Réglé', match: r => r.status === 'paid', collapsed: true },
    ],
    ...over,
  }));

  it('renders one tbody per group with a rowgroup header over every column', () => {
    const html = render();
    expect(html.match(/<tbody/g)?.length).toBe(3);
    expect(html).toContain('<th scope="rowgroup" colSpan="3">');
    expect(html).toContain('En retard');
    expect(html).toContain('2 factures');
    expect(html).toContain('Autres');
  });

  it('keeps a collapsed group closed behind a toggle, with its rows out of the page', () => {
    const html = render();
    expect(html).toMatch(/<button type="button" class="dt-group-btn" aria-expanded="false">/);
    expect(html).not.toContain('FACT-2026-0034');
    expect(html).toContain('FACT-2026-0031');
    expect(html).toContain('4 factures');
  });

  it('shows the empty message when nothing is left', () => {
    expect(render({ rows: [] })).toContain('Aucune facture ne correspond.');
  });
});

describe('<SummaryStrip> delta and note', () => {
  it('renders a delta pill under the value and a titled one-line note', () => {
    const strip = renderToStaticMarkup(createElement(SummaryStrip, {
      items: [{ label: 'Encaissé', value: '2 100 000', note: 'sur 14 factures réglées ce mois', delta: { text: '+12 % vs octobre', tone: 'good' } }],
    }));
    expect(strip).toContain('<span class="dt-strip-delta good">+12 % vs octobre</span>');
    expect(strip).toContain('title="sur 14 factures réglées ce mois"');
    expect(strip.indexOf('dt-strip-delta')).toBeLessThan(strip.indexOf('dt-strip-note'));
  });

  it('renders as before without a delta', () => {
    const strip = renderToStaticMarkup(createElement(SummaryStrip, { items: [{ label: 'Total', value: '3' }] }));
    expect(strip).toBe('<dl class="dt-strip" style="grid-template-columns:repeat(1, minmax(0, 1fr))"><div><dt>Total</dt><dd class="dt-strip-value">3</dd></div></dl>');
  });
});
