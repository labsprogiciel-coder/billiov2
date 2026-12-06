// The tax offices of Burkina Faso a client can belong to (the « Service des impôts » of its record), and how a tax office
// written on a document (« DCI Ouaga III », « Direction des grandes entreprises ») maps to one of them.

export interface FiscalDivisionOption { value: string; label: string }
export interface FiscalDivisionGroup { label: string; options: FiscalDivisionOption[] }

export const FISCAL_DIVISION_GROUPS: FiscalDivisionGroup[] = [
  {
    label: 'DGE — Direction des Grandes Entreprises',
    options: [
      { value: 'DGE', label: 'Direction des grandes entreprises' },
    ],
  },
  {
    label: 'DME — Directions des Moyennes Entreprises',
    options: [
      { value: 'DME du Centre 1',       label: 'DME du Centre 1' },
      { value: 'DME du Centre 2',       label: 'DME du Centre 2' },
      { value: 'DME du Centre 3',       label: 'DME du Centre 3' },
      { value: 'DME du Centre 4',       label: 'DME du Centre 4' },
      { value: 'DME du Centre 5',       label: 'DME du Centre 5' },
      { value: 'DME des Hauts-Bassins', label: 'DME des Hauts-Bassins' },
    ],
  },
  {
    label: 'DCI — Directions du Centre des Impôts',
    options: [
      { value: 'DCI Ouaga 1',        label: 'DCI Ouaga 1' },
      { value: 'DCI Ouaga 2',        label: 'DCI Ouaga 2' },
      { value: 'DCI Ouaga 3',        label: 'DCI Ouaga 3' },
      { value: 'DCI Ouaga 4',        label: 'DCI Ouaga 4' },
      { value: 'DCI Ouaga 5',        label: 'DCI Ouaga 5' },
      { value: 'DCI Ouaga 6',        label: 'DCI Ouaga 6' },
      { value: 'DCI Ouaga 7',        label: 'DCI Ouaga 7' },
      { value: 'DCI Ouaga 8',        label: 'DCI Ouaga 8' },
      { value: 'DCI Ouaga 9',        label: 'DCI Ouaga 9' },
      { value: 'DCI Bobo 1',         label: 'DCI Bobo 1' },
      { value: 'DCI Bobo 2',         label: 'DCI Bobo 2' },
      { value: 'DCI Bobo 3',         label: 'DCI Bobo 3' },
      { value: 'DCI Bobo 4',         label: 'DCI Bobo 4' },
      { value: "DCI de N'Dorola",    label: "DCI de N'Dorola" },
      { value: 'DCI de Samorogouan', label: 'DCI de Samorogouan' },
    ],
  },
  {
    label: 'DRI — Directions Régionales des Impôts',
    options: [
      { value: 'DRI du Centre-Est',           label: 'DRI du Centre-Est' },
      { value: 'DRI du Centre-Ouest',         label: 'DRI du Centre-Ouest' },
      { value: 'DRI du Centre-Nord',          label: 'DRI du Centre-Nord' },
      { value: 'DRI du Centre-Sud',           label: 'DRI du Centre-Sud' },
      { value: 'DRI des Cascades',            label: 'DRI des Cascades' },
      { value: 'DRI de la Boucle du Mouhoun', label: 'DRI de la Boucle du Mouhoun' },
      { value: 'DRI du Sahel',                label: 'DRI du Sahel' },
      { value: "DRI de l'Est",                label: "DRI de l'Est" },
      { value: 'DRI du Sud-Ouest',            label: 'DRI du Sud-Ouest' },
      { value: 'DRI du Nord',                 label: 'DRI du Nord' },
      { value: 'DRI du Plateau central',      label: 'DRI du Plateau central' },
    ],
  },
  {
    label: 'DPI — Directions Provinciales des Impôts',
    options: [
      { value: 'DPI du Kénédougou', label: 'DPI du Kénédougou' },
      { value: 'DPI du Tuy',        label: 'DPI du Tuy' },
      { value: 'DPI du Boulgou',    label: 'DPI du Boulgou' },
    ],
  },
];

export const FISCAL_DIVISIONS: FiscalDivisionOption[] = FISCAL_DIVISION_GROUPS.flatMap(g => g.options);

export function fiscalDivisionLabel(value: string): string {
  return FISCAL_DIVISIONS.find(o => o.value === value)?.label ?? value;
}

const ROMAN: Record<string, string> = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9' };

/** « DCI de Ouaga III » → « dci ouaga 3 »: lower case, no accents, no articles, roman numbers as digits. */
function foldDivision(raw: string): string {
  return raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim()
    .split(' ').filter(w => !['de', 'du', 'des', 'la', 'le', 'l', 'd'].includes(w))
    .map(w => ROMAN[w] ?? w).join(' ')
    .replace(/\bouagadougou\b/g, 'ouaga').replace(/\bbobo dioulasso\b/g, 'bobo');
}

/**
 * The tax office's value (FiscalDivisionSelect) for a text read on a document or typed on a record, or null when it is
 * none of them for sure: a code (« DCI Ouaga 3 »), its label, or the same once articles, accents and roman numbers are
 * set aside (« DCI de Ouaga III »). Never a guess: « DME Ouaga I » matches nothing (the DMEs are « du Centre »).
 */
export function matchFiscalDivision(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const exact = FISCAL_DIVISIONS.find(o => o.value === raw.trim() || o.label === raw.trim());
  if (exact) return exact.value;
  const f = foldDivision(raw);
  if (f === 'dge') return 'DGE';
  return FISCAL_DIVISIONS.find(o => foldDivision(o.value) === f || foldDivision(o.label) === f)?.value ?? null;
}

/**
 * The group of a tax office (« Division fiscale »): the code before « — » of its group's label (« DGE », « DME »,
 * « DCI »…), or null when the value is none of the offices.
 */
export function fiscalDivisionGroup(raw: string | null | undefined): string | null {
  const value = matchFiscalDivision(raw);
  if (!value) return null;
  const group = FISCAL_DIVISION_GROUPS.find(g => g.options.some(o => o.value === value));
  return group ? group.label.split('—')[0].trim() : null;
}
