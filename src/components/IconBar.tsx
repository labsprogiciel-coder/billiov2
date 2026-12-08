// Row of small square icon buttons for the actions of a row or a record
// (encaisser, relancer, télécharger…). Each button has its label as accessible
// name and as a tooltip on hover and keyboard focus; a red badge can count
// what waits (« Relancer · 1 facture en retard »). Trailing items (Modifier…)
// come after a thin separator.
//
// The icon takes the colour of its action family (pay, warn, danger, brand,
// neutral: src/lib/icon-tone.ts), derived from its name unless `tone` says
// otherwise; the frame stays neutral and takes a tint of that colour on hover.
// Given `actions`, a table row shows at most `max` (3) of them: the ones that move
// the row forward, then « ⋯ » with the rest, Supprimer last.

import type { ReactNode } from 'react';
import Icon from '@/components/Icon';
import MoreMenu from '@/components/MoreMenu';
import { fitRowActions, iconTone, type IconTone } from '@/lib/icon-tone';

export interface IconButtonProps {
  /** Icon name from src/icons.ts. */
  icon: string;
  /** Short action label, e.g. « Relancer ». */
  label: string;
  onClick: () => void;
  /** Red count on the button; `label` says what it counts, e.g. « 1 facture en retard ». Hidden at 0. */
  badge?: { count: number; label: string };
  /** Shown but inactive; `hint` (e.g. « Déjà réglée ») then replaces the label in the tooltip. */
  disabled?: boolean;
  hint?: string;
  /** Same as `tone="danger"`. */
  danger?: boolean;
  /** Colour family of the icon; by default the family of `icon`. */
  tone?: IconTone;
}

/** Accessible name of an icon button, with what its badge counts. */
function iconButtonName(label: string, badge?: { count: number; label: string }, hint?: string): string {
  return [label, badge && badge.count > 0 ? badge.label : null, hint ?? null].filter(Boolean).join(' · ');
}

export function IconButton({ icon, label, onClick, badge, disabled, hint, danger, tone }: IconButtonProps) {
  const showBadge = !!badge && badge.count > 0;
  const family = tone ?? (danger ? 'danger' : iconTone(icon));
  return (
    <button
      type="button"
      className={`ib-btn tone-${family}`}
      aria-label={iconButtonName(label, badge, disabled ? hint : undefined)}
      // aria-disabled, not disabled: the button stays focusable so its tooltip can be read
      aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) onClick(); }}
    >
      <Icon name={icon} size={14} ariaHidden />
      {showBadge && <span className="ib-badge" aria-hidden="true">{badge.count > 99 ? '99+' : badge.count}</span>}
      <span className="ib-tip" aria-hidden="true">{disabled && hint ? hint : showBadge ? `${label} · ${badge.label}` : label}</span>
    </button>
  );
}

/** One action of a row, as `IconBar` lays it out (visible or in « ⋯ »). */
export interface IconAction extends IconButtonProps {
  /** Unique within the bar; the label by default. */
  key?: string;
  /** Label in « ⋯ », where there is room for it, e.g. « Télécharger le PDF » for « PDF ». */
  menuLabel?: string;
  /** Moves the row forward (Encaisser, Accepté / Refusé): stays visible when the row overflows. */
  forward?: boolean;
}

export interface IconBarProps {
  /** Name of the group, e.g. « Actions pour FACT-2026-0031 ». */
  label: string;
  children?: ReactNode;
  /** Items after a separator, e.g. Modifier. */
  trailing?: ReactNode;
  /**
   * The actions of a table row, after `children`: at most `max` buttons, the extra
   * ones in « ⋯ ». Danger actions (Supprimer) come last, after a separator.
   */
  actions?: IconAction[];
  /** Buttons a row shows at most, « ⋯ » included (3). */
  max?: number;
  className?: string;
}

/** Name of the « ⋯ » button of a bar. */
export const MORE_LABEL = 'Autres actions';

export default function IconBar({ label, children, trailing, actions, max = 3, className }: IconBarProps) {
  let laid: ReactNode = null;
  let after: ReactNode = trailing;
  if (actions) {
    const { visible, menu } = fitRowActions(actions, max);
    const button = (a: IconAction) => (
      <IconButton
        key={a.key ?? a.label} icon={a.icon} label={a.label} onClick={a.onClick} badge={a.badge}
        disabled={a.disabled} hint={a.hint} danger={a.danger} tone={a.tone}
      />
    );
    const risky = visible.filter(a => a.danger);
    laid = <>
      {visible.filter(a => !a.danger).map(button)}
      {menu.length > 0 && (
        <MoreMenu
          label={MORE_LABEL} tip={MORE_LABEL} className="ib-btn tone-neutral"
          items={menu.map(a => ({
            label: a.menuLabel ?? a.label, icon: a.icon, tone: a.tone, danger: a.danger,
            disabled: a.disabled, hint: a.hint, run: a.onClick,
          }))}
        />
      )}
    </>;
    if (risky.length) after = <>{risky.map(button)}{trailing}</>;
  }
  return (
    <div className={`ib-bar${className ? ` ${className}` : ''}`} role="group" aria-label={label}>
      {children}
      {laid}
      {after && <><span className="ib-sep" aria-hidden="true" />{after}</>}
    </div>
  );
}
