// « Chaque action a son « Annuler » »: after an action, the affected row turns
// into this green line in place (no floating toast) for 8 s, then goes away
// (onExpire). « Annuler » calls onUndo; while it runs the button is busy, and
// if it fails the error shows in the line, which stays. Hovering or focusing
// the line pauses the countdown. As a table row (`colSpan`) or a block (cards).
// Screen readers: a live region is only read out when its content changes after
// it is in the page, so a hidden one is mounted empty and filled just after.
// Without onUndo (nothing to take back, e.g. a reminder prepared), the button
// reads « Fermer » and removes the line at once.

import { useEffect, useState, type FocusEvent, type ReactNode } from 'react';
import Icon from '@/components/Icon';
import { useUndoable, UNDO_DELAY_MS, type Countdown } from '@/lib/use-undoable';

export interface ConfirmRowProps {
  /** What was done, e.g. « Paiement de 150 000 F CFA enregistré ». */
  text: ReactNode;
  /** Grey detail after it, e.g. « FACT-2026-0031 · Kossi BTP ». */
  sub?: ReactNode;
  /** Takes the action back; absent, the line offers « Fermer » instead. */
  onUndo?: () => void | Promise<void>;
  onExpire: () => void;
  delay?: number;
  /**
   * The page's countdown (src/lib/use-deferred.ts), when the action must happen even if the line
   * leaves the screen: the line then only pauses it and stops it on « Annuler ».
   */
  countdown?: Countdown;
  /** Renders a <tr> with one cell over this many columns; without it, a block. */
  colSpan?: number;
  className?: string;
}

const noop = () => {};

export default function ConfirmRow({ text, sub, onUndo, onExpire, delay = UNDO_DELAY_MS, countdown, colSpan, className }: ConfirmRowProps) {
  const { busy, error, undo, hold, release } = useUndoable({ onUndo: onUndo ?? noop, onExpire, delay, countdown });
  const [announce, setAnnounce] = useState(false);
  useEffect(() => { const t = setTimeout(() => setAnnounce(true), 0); return () => clearTimeout(t); }, []);

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) release('focus');
  };

  const line = (
    <div
      className={`confirm-line${colSpan === undefined ? ' confirm-block' : ''}${error ? ' has-error' : ''}${colSpan === undefined && className ? ` ${className}` : ''}`}
      onMouseEnter={() => hold('hover')}
      onMouseLeave={() => release('hover')}
      onFocus={() => hold('focus')}
      onBlur={onBlur}
    >
      <span className="sr-only" role="status" aria-live="polite">
        {announce && <>{text}{sub && <> · {sub}</>}{error && <> · Annulation impossible : {error}</>}</>}
      </span>
      <Icon name="check" size={15} className="confirm-ic" ariaHidden />
      <span className="confirm-text">
        <span className="confirm-main">{text}</span>
        {sub && <span className="confirm-sub">{sub}</span>}
        {error && <span className="confirm-err">Annulation impossible : {error}</span>}
      </span>
      {onUndo ? (
        <button type="button" className="confirm-undo" onClick={() => { void undo(); }} disabled={busy} aria-busy={busy || undefined}>
          {busy ? 'Annulation…' : 'Annuler'}
        </button>
      ) : (
        <button type="button" className="confirm-undo" onClick={onExpire}>Fermer</button>
      )}
    </div>
  );

  if (colSpan === undefined) return line;
  return (
    <tr className={`confirm-row${className ? ` ${className}` : ''}`}>
      <td colSpan={colSpan}>{line}</td>
    </tr>
  );
}
