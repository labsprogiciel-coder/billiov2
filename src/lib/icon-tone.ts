// Colour family of an icon action (board « Icônes d’action »): the icon takes the
// colour of what the action does, the frame stays neutral.
//   pay     — money or stock coming in: Encaisser, Entrée de marchandise, Accepté
//   warn    — to chase: Relancer
//   danger  — refuse, delete: Refusé, Supprimer
//   brand   — create, edit, move forward: Nouvelle facture, Modifier, Facturer, Corriger, Créer un avoir
//   neutral — look, export: PDF, Voir, Mouvements, Dupliquer, « ⋯ »
// And, for a table row, which actions stay visible when there are more than 3.

export type IconTone = 'pay' | 'warn' | 'danger' | 'brand' | 'neutral';

const TONES: Record<string, IconTone> = {
  cash: 'pay',
  package: 'pay',
  'box-plus': 'pay',
  check: 'pay',
  'circle-check': 'pay',
  bell: 'warn',
  x: 'danger',
  trash: 'danger',
  'file-plus': 'brand',
  edit: 'brand',
  pencil: 'brand',
  'arrow-right': 'brand',
  'receipt-minus': 'brand',
  send: 'brand',
  plus: 'brand',
  'user-plus': 'brand',
  download: 'neutral',
  eye: 'neutral',
  history: 'neutral',
  copy: 'neutral',
  dots: 'neutral',
  // Undoing a reconciliation is not a deletion: grey, not red
  'circle-x': 'neutral',
};

/** The colour family of an icon; neutral for an icon no action family claims. */
export function iconTone(icon: string): IconTone {
  return TONES[icon] ?? 'neutral';
}

/** The icon names given a family, for the tests. */
export const TONED_ICONS: Readonly<Record<string, IconTone>> = TONES;

export interface RowAction {
  /** Moves the row forward (Encaisser, Accepté / Refusé…): kept visible first when the row overflows. */
  forward?: boolean;
  /** Supprimer: after a separator when visible, last in « ⋯ » otherwise. */
  danger?: boolean;
}

/**
 * The actions a table row shows and those « ⋯ » holds. Up to `max` actions all stay
 * visible. Beyond, the row keeps `max - 1` of them — those marked `forward` first, in
 * their order, then the others — and the rest goes into « ⋯ », Supprimer always there,
 * always last.
 */
export function fitRowActions<T extends RowAction>(actions: readonly T[], max = 3): { visible: T[]; menu: T[] } {
  if (actions.length <= max) return { visible: [...actions], menu: [] };
  const keep = Math.max(0, max - 1);
  const candidates = [...actions.filter(a => a.forward && !a.danger), ...actions.filter(a => !a.forward && !a.danger)];
  const visible = new Set(candidates.slice(0, keep));
  const rest = actions.filter(a => !visible.has(a));
  return {
    visible: actions.filter(a => visible.has(a)),
    menu: [...rest.filter(a => !a.danger), ...rest.filter(a => a.danger)],
  };
}
