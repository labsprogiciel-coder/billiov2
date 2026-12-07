// Row of small square icon buttons for the actions of a row or a record
// (encaisser, relancer, télécharger…). Each button has its label as accessible
// name and as a tooltip on hover and keyboard focus; a red badge can count
// what waits (« Relancer · 1 facture en retard »). Trailing items (Modifier…)
// come after a thin separator.

import type { ReactNode } from 'react';
import Icon from '@/components/Icon';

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
  danger?: boolean;
}

/** Accessible name of an icon button, with what its badge counts. */
function iconButtonName(label: string, badge?: { count: number; label: string }, hint?: string): string {
  return [label, badge && badge.count > 0 ? badge.label : null, hint ?? null].filter(Boolean).join(' · ');
}

export function IconButton({ icon, label, onClick, badge, disabled, hint, danger }: IconButtonProps) {
  const showBadge = !!badge && badge.count > 0;
  return (
    <button
      type="button"
      className={`ib-btn${danger ? ' danger' : ''}`}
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

export interface IconBarProps {
  /** Name of the group, e.g. « Actions pour FACT-2026-0031 ». */
  label: string;
  children: ReactNode;
  /** Items after a separator, e.g. Modifier. */
  trailing?: ReactNode;
  className?: string;
}

export default function IconBar({ label, children, trailing, className }: IconBarProps) {
  return (
    <div className={`ib-bar${className ? ` ${className}` : ''}`} role="group" aria-label={label}>
      {children}
      {trailing && <><span className="ib-sep" aria-hidden="true" />{trailing}</>}
    </div>
  );
}
