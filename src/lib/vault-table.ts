// The Coffre's list, lot 4 (board « Coffre »): « ce qui reste à traiter d’abord ».
// Pure rules for src/pages/accounting/VaultPage.tsx, tested in src/lib/tests/vault-table.test.ts:
//   * the figures (À vérifier, Non rattachés, Ajoutés ce mois with its change against last month);
//   * the filter chips, whose counters are the filters (À vérifier (5), Non rattachés (2), types, Corbeille);
//   * the groups: « À traiter » (à vérifier, then non rattachés) first, then « Traités », by date;
//   * the short dates (« 05/12 ») and the grey line under a document's name.

import {
  DOC_KIND_LABEL, FIELD_LABEL, fieldsToCheck, isStaleReading, isUnlinked, readStateLabel,
  type DocKind, type FieldKey, type VaultDocument,
} from '@/lib/vault';

const todayIso = () => new Date().toISOString().slice(0, 10);
const plural = (n: number, one: string, many: string) => `${n}\u00a0${n > 1 ? many : one}`;

// ---- what waits ------------------------------------------------------------------------------------------------

/** Values read with a doubt, still to check: the « À vérifier » of the page. */
export function isToCheck(doc: VaultDocument, today = todayIso()): boolean {
  return doc.source === 'vault' && doc.readStatus === 'to_check' && fieldsToCheck(doc, today).length > 0;
}

/** Linked to no client, invoice, entry…: the « Non rattachés » of the page (never a client's KYB file). */
export function isVaultUnlinked(doc: VaultDocument): boolean {
  return doc.source === 'vault' && isUnlinked(doc);
}

export type VaultGroup = 'check' | 'unlinked' | 'done';

/** Where a document is listed: to check first, then unlinked, then done. */
export function vaultGroupOf(doc: VaultDocument, today = todayIso()): VaultGroup {
  if (isToCheck(doc, today)) return 'check';
  if (isVaultUnlinked(doc)) return 'unlinked';
  return 'done';
}

/** The document's own date, else the day it was added. */
export const docDay = (d: VaultDocument) => d.docDate ?? d.uploadedAt.slice(0, 10);

const GROUP_RANK: Record<VaultGroup, number> = { check: 0, unlinked: 1, done: 2 };

/** Rows in the order of the board: to check, unlinked (newest added first), then the others by date, newest first. */
export function vaultRowOrder<T extends VaultDocument>(docs: T[], today = todayIso()): T[] {
  return [...docs].sort((a, b) => {
    const ga = vaultGroupOf(a, today), gb = vaultGroupOf(b, today);
    if (ga !== gb) return GROUP_RANK[ga] - GROUP_RANK[gb];
    if (ga === 'done') return docDay(b).localeCompare(docDay(a)) || b.uploadedAt.localeCompare(a.uploadedAt);
    return b.uploadedAt.localeCompare(a.uploadedAt);
  });
}

/** « 5 à vérifier · 2 non rattachés » (a part at 0 is left out). */
export function todoSummary(docs: VaultDocument[], today = todayIso()): string {
  const check = docs.filter(d => vaultGroupOf(d, today) === 'check').length;
  const unlinked = docs.filter(d => vaultGroupOf(d, today) === 'unlinked').length;
  return [
    check ? `${check}\u00a0à vérifier` : '',
    unlinked ? plural(unlinked, 'non rattaché', 'non rattachés') : '',
  ].filter(Boolean).join(' · ');
}

/** « 212 documents · par date ». */
export function doneSummary(docs: VaultDocument[]): string {
  return `${plural(docs.length, 'document', 'documents')} · par date`;
}

// ---- figures ---------------------------------------------------------------------------------------------------

export interface VaultFigures {
  toCheck: number;
  unlinked: number;
  /** Documents added this calendar month, and the month before. */
  addedThisMonth: number;
  addedLastMonth: number;
  /** Of those added this month: read by the AI with no doubt (read, and no value had to be corrected). */
  readCleanThisMonth: number;
  /** A document was added before this month: there is something to compare with. */
  hasHistory: boolean;
}

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
/** The local month of an ISO timestamp, « 2026-12 ». */
const monthOf = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 7) : monthKey(d);
};

/** The figures of the cards, from the Coffre's own documents (never the trash, never the KYB files). */
export function vaultFigures(docs: VaultDocument[], now = new Date()): VaultFigures {
  const today = now.toISOString().slice(0, 10);
  const vault = docs.filter(d => d.source === 'vault');
  const thisMonth = monthKey(now);
  const lastMonth = monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const added = vault.filter(d => monthOf(d.uploadedAt) === thisMonth);
  return {
    toCheck: vault.filter(d => isToCheck(d, today)).length,
    unlinked: vault.filter(isVaultUnlinked).length,
    addedThisMonth: added.length,
    addedLastMonth: vault.filter(d => monthOf(d.uploadedAt) === lastMonth).length,
    readCleanThisMonth: added.filter(d => d.readStatus === 'read' && !Object.values(d.fields).some(m => m?.source === 'user')).length,
    hasHistory: vault.some(d => monthOf(d.uploadedAt) < thisMonth),
  };
}

const MONTH_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

/** « nov. »: the month before `now`. */
export function lastMonthShort(now = new Date()): string {
  return MONTH_SHORT[new Date(now.getFullYear(), now.getMonth() - 1, 1).getMonth()]!;
}

/**
 * The pill of « Ajoutés ce mois »: « +9 vs nov. », « −3 vs nov. » or « stable vs nov. »; none without history
 * (the board's rule: no pill when there is nothing to compare with). As every change pill (Common.dc.html,
 * « verte ou rouge »): more documents filed reads green, fewer red.
 */
export function addedDelta(f: Pick<VaultFigures, 'addedThisMonth' | 'addedLastMonth' | 'hasHistory'>, now = new Date()): { text: string; tone?: 'good' | 'late' } | undefined {
  if (!f.hasHistory) return undefined;
  const diff = f.addedThisMonth - f.addedLastMonth;
  const vs = `vs\u00a0${lastMonthShort(now)}`;
  if (diff === 0) return { text: `stable ${vs}` };
  return diff > 0 ? { text: `+${diff} ${vs}`, tone: 'good' } : { text: `−${-diff} ${vs}`, tone: 'late' };
}

export interface VaultCard {
  key: 'check' | 'unlinked' | 'added';
  label: string;
  value: number;
  unit: string;
  /** The grey « sur quoi » line. */
  note: string;
  delta?: { text: string; tone?: 'good' | 'late' };
  /** The filter the card selects (À vérifier, Non rattachés). */
  filter?: VaultFilter;
}

const docs = (n: number) => (n > 1 ? 'documents' : 'document');

export function vaultCards(f: VaultFigures, now = new Date()): VaultCard[] {
  return [
    {
      key: 'check', label: 'À vérifier', value: f.toCheck, unit: docs(f.toCheck), filter: 'check',
      note: f.toCheck ? 'valeurs lues par l’IA avec un doute' : 'aucune valeur douteuse',
    },
    {
      key: 'unlinked', label: 'Non rattachés', value: f.unlinked, unit: docs(f.unlinked), filter: 'unlinked',
      note: f.unlinked ? 'ni client, ni facture, ni écriture' : 'tout est rattaché',
    },
    {
      key: 'added', label: 'Ajoutés ce mois', value: f.addedThisMonth, unit: docs(f.addedThisMonth),
      delta: addedDelta(f, now),
      note: f.addedThisMonth ? `dont ${f.readCleanThisMonth} lu${f.readCleanThisMonth > 1 ? 's' : ''} sans doute` : 'aucun document ce mois',
    },
  ];
}

// ---- filters ---------------------------------------------------------------------------------------------------

export type VaultFilter = 'all' | 'check' | 'unlinked' | DocKind | 'trash';

/** The type chips, in the board's order; the first three always show, the others once they have a document. */
export const TYPE_FILTERS: { kind: DocKind; label: string; always: boolean }[] = [
  { kind: 'facture_fournisseur', label: 'Factures fournisseur', always: true },
  { kind: 'recu', label: 'Reçus', always: true },
  { kind: 'releve', label: 'Relevés', always: true },
  { kind: 'contrat', label: 'Contrats', always: false },
  { kind: 'attestation', label: 'Attestations', always: false },
  { kind: 'autre', label: 'Autres', always: false },
];

/** Whether a live document passes a filter (the trash lists other rows: see the page). */
export function matchesFilter(doc: VaultDocument, filter: VaultFilter, today = todayIso()): boolean {
  switch (filter) {
    case 'all': return true;
    case 'check': return isToCheck(doc, today);
    case 'unlinked': return isVaultUnlinked(doc);
    case 'trash': return false;
    default: return doc.kind === filter;
  }
}

export interface FilterChip { key: VaultFilter; label: string; count?: number }

/**
 * The chips: Tous, À vérifier (n), Non rattachés (n), the types, then Corbeille (n) when the user has a
 * trash (owners and admins: `trashCount` given). The counters are what the chips filter.
 */
export function filterChips(docs: VaultDocument[], trashCount: number | null, today = todayIso()): FilterChip[] {
  const chips: FilterChip[] = [
    { key: 'all', label: 'Tous' },
    { key: 'check', label: 'À vérifier', count: docs.filter(d => isToCheck(d, today)).length },
    { key: 'unlinked', label: 'Non rattachés', count: docs.filter(isVaultUnlinked).length },
  ];
  for (const t of TYPE_FILTERS) {
    if (t.always || docs.some(d => d.kind === t.kind)) chips.push({ key: t.kind, label: t.label });
  }
  if (trashCount !== null) chips.push({ key: 'trash', label: 'Corbeille', count: trashCount });
  return chips;
}

/** Lower case, no accents: « Relevé Coris » and « releve coris » match. */
export const foldText = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Every word typed is in `text` (in any order). */
export function matchesQuery(text: string, query: string): boolean {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = foldText(text);
  return words.every(w => hay.includes(w));
}

/** What « Rechercher… » looks into. */
export function vaultSearchText(d: VaultDocument, linkText = ''): string {
  return [d.title, d.fileName, d.supplierName, d.supplierIfu, d.docNumber, DOC_KIND_LABEL[d.kind], linkText].filter(Boolean).join(' ');
}

// ---- cells -----------------------------------------------------------------------------------------------------

/** « 05/12 » this year, « 05/12/2025 » another year. */
export function shortDate(iso: string, today = todayIso()): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  if (!y || !m || !d) return iso;
  return y === today.slice(0, 4) ? `${d}/${m}` : `${d}/${m}/${y}`;
}

const FIELD_DOUBT: Partial<Record<FieldKey, string>> = {
  amount_ttc: 'montant incertain', amount_ht: 'montant HT incertain', amount_tva: 'TVA incertaine',
  doc_date: 'date incertaine', doc_number: 'numéro incertain', supplier_name: 'fournisseur incertain',
  supplier_ifu: 'IFU incertain', kind: 'type incertain',
};

/**
 * The grey line under a document's name: what the AI read and what is doubtful (« lu par l’IA · montant
 * incertain »), the reading's state while it isn't read, else who added it.
 */
export function docSubLine(doc: VaultDocument, today = todayIso()): string {
  if (doc.source === 'kyb') return 'dossier KYB du client';
  const doubts = isToCheck(doc, today) ? fieldsToCheck(doc, today) : [];
  if (doubts.length) {
    const first = doubts[0]!;
    const what = FIELD_DOUBT[first] ?? `${FIELD_LABEL[first].toLowerCase()} incertain`;
    return `lu par l’IA · ${what}${doubts.length > 1 ? ` (+${doubts.length - 1})` : ''}`;
  }
  if (isStaleReading(doc) || ['pending', 'reading', 'failed', 'unreadable'].includes(doc.readStatus)) {
    return readStateLabel(doc, today).toLowerCase();
  }
  if (Object.values(doc.fields).some(m => m?.source === 'ocr')) return 'lu par l’IA';
  return doc.uploadedByName ? `ajouté par ${doc.uploadedByName}` : 'ajouté au Coffre';
}

/** The value of the table that is doubtful, when the table shows it: the TTC amount, or the date. */
export function doubtfulCell(doc: VaultDocument, key: 'amount_ttc' | 'doc_date', today = todayIso()): boolean {
  return isToCheck(doc, today) && fieldsToCheck(doc, today).includes(key);
}
