// Filtering, counting and paging for the shared dense table (PRO-163,
// src/components/DataTable.tsx). Kept free of React so it can be tested.

export interface StatusFilter<T> {
  key: string;
  label: string;
  match: (row: T) => boolean;
}

export interface TableQuery<T> {
  /** Key of the active status filter; 'all' (or an unknown key) keeps every row. */
  filter: string;
  filters: StatusFilter<T>[];
  /** Free text typed in the search box. */
  query: string;
  searchText?: (row: T) => string;
  /** « Mes … »: keep only the user's own rows. */
  mineOnly: boolean;
  isMine?: (row: T) => boolean;
}

/** Lower case, no accents, single spaces: « Écheance  » matches « echeance ». */
export function normalizeSearch(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Rows kept by the « Toutes / Mes … » switch and the search box (not the status filter). */
function scoped<T>(rows: T[], q: TableQuery<T>): T[] {
  const words = normalizeSearch(q.query).split(' ').filter(Boolean);
  return rows.filter(r => {
    if (q.mineOnly && q.isMine && !q.isMine(r)) return false;
    if (!words.length || !q.searchText) return true;
    const hay = normalizeSearch(q.searchText(r));
    return words.every(w => hay.includes(w));
  });
}

/** The rows to show: switch, search, then status filter. */
export function applyTableQuery<T>(rows: T[], q: TableQuery<T>): T[] {
  const base = scoped(rows, q);
  const f = q.filters.find(x => x.key === q.filter);
  return f ? base.filter(f.match) : base;
}

/**
 * How many rows each status filter would show, given the switch and the
 * search, so the counts on the filter chips match what clicking them shows.
 */
export function filterCounts<T>(rows: T[], q: TableQuery<T>): Record<string, number> {
  const base = scoped(rows, q);
  const counts: Record<string, number> = { all: base.length };
  for (const f of q.filters) counts[f.key] = base.filter(f.match).length;
  return counts;
}

export interface PageSlice<T> {
  rows: T[];
  /** 1-based, clamped to the pages that exist. */
  page: number;
  pageCount: number;
  /** 1-based index of the first and last row shown (0 when empty). */
  from: number;
  to: number;
  total: number;
}

export function paginate<T>(rows: T[], page: number, size: number): PageSlice<T> {
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const start = (p - 1) * size;
  const slice = rows.slice(start, start + size);
  return { rows: slice, page: p, pageCount, from: total ? start + 1 : 0, to: start + slice.length, total };
}

/** Page numbers to show in the pager: first, last, and the current one's neighbours, with gaps as null. */
export function pagerItems(page: number, pageCount: number): (number | null)[] {
  const keep = new Set([1, pageCount, page - 1, page, page + 1].filter(n => n >= 1 && n <= pageCount));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}

// ── Row groups ──────────────────────────────────────────────────────────────
// A table can list its rows in ordered groups (« En retard », « À venir »,
// « Réglé »…), each under a header row. How paging works with groups:
//  - the group order is applied first, then the rows are paged: a page holds
//    `size` rows, header rows don't count;
//  - a group that goes on over a page break gets its header again at the top
//    of the next page (`continued`);
//  - a collapsed group adds no rows, only its header, which sits on the page
//    of the row just before it (page 1 when nothing comes before it).

export interface GroupDef<T> {
  key: string;
  match: (row: T) => boolean;
}

export interface GroupedRows<T> {
  key: string;
  rows: T[];
}

/** Key of the trailing group that takes the rows no group matches. */
export const REST_GROUP = '__rest';

/**
 * The rows in group order, each row in the first group it matches, the others
 * last under REST_GROUP. Keeps the row order inside a group; leaves out empty groups.
 */
export function groupRows<T>(rows: T[], groups: GroupDef<T>[]): GroupedRows<T>[] {
  const buckets = new Map<string, T[]>([...groups.map(g => [g.key, []] as [string, T[]]), [REST_GROUP, []]]);
  for (const r of rows) {
    const g = groups.find(x => x.match(r));
    buckets.get(g ? g.key : REST_GROUP)!.push(r);
  }
  return [...buckets].filter(([, rs]) => rs.length > 0).map(([key, rs]) => ({ key, rows: rs }));
}

export type GroupedItem<T> =
  | { kind: 'header'; group: string; continued: boolean }
  | { kind: 'row'; group: string; row: T };

export interface GroupedPage<T> extends PageSlice<T> {
  /** Header and row items of the page, in display order. */
  items: GroupedItem<T>[];
}

/** One page of grouped rows (see the rules above). `rows` and the counts only cover rows of open groups. */
export function paginateGroups<T>(
  grouped: GroupedRows<T>[],
  isCollapsed: (key: string) => boolean,
  page: number,
  size: number,
): GroupedPage<T> {
  const open = grouped.filter(g => !isCollapsed(g.key));
  const slice = paginate(open.flatMap(g => g.rows), page, size);
  const start = slice.from ? slice.from - 1 : 0;
  const end = start + slice.rows.length;
  const items: GroupedItem<T>[] = [];
  let pos = 0;
  for (const g of grouped) {
    if (isCollapsed(g.key)) {
      const onPage = pos === 0 ? 1 : Math.ceil(pos / size);
      if (onPage === slice.page) items.push({ kind: 'header', group: g.key, continued: false });
      continue;
    }
    const from = Math.max(pos, start);
    const to = Math.min(pos + g.rows.length, end);
    if (from < to) {
      items.push({ kind: 'header', group: g.key, continued: from > pos });
      for (const row of g.rows.slice(from - pos, to - pos)) items.push({ kind: 'row', group: g.key, row });
    }
    pos += g.rows.length;
  }
  return { ...slice, items };
}
