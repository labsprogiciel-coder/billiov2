// The countdown of an « Annuler » line (src/components/ConfirmRow.tsx): after an
// action, the affected row turns into a green confirmation line for 8 s, then
// goes away. The countdown pauses while the line is hovered or focused (WCAG
// 2.2.1: enough time), and stops while an undo runs. If the undo fails, the line
// shows why and runs a fresh 8 s countdown, so it still goes away.

import { useCallback, useEffect, useRef, useState } from 'react';

/** How long a confirmation line stays, in ms. */
export const UNDO_DELAY_MS = 8000;

export type HoldReason = 'hover' | 'focus';

export interface Countdown {
  /** Holds the countdown for one reason; it runs again once no reason is left. */
  hold: (reason: HoldReason) => void;
  release: (reason: HoldReason) => void;
  /** Stops it for good: `onDone` won't be called (until `restart`). */
  stop: () => void;
  /** Runs the whole delay again, from now (still held for the reasons that hold it). */
  restart: () => void;
  /** Time left, in ms. */
  remaining: () => number;
}

/** A pausable one-shot timer, free of React so it can be tested with fake timers. */
export function createCountdown(delay: number, onDone: () => void): Countdown {
  let left = delay;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const holds = new Set<HoldReason>();

  const run = () => {
    if (stopped || timer || holds.size) return;
    startedAt = Date.now();
    timer = setTimeout(() => { timer = null; stopped = true; left = 0; onDone(); }, left);
  };
  const pause = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    left = Math.max(0, left - (Date.now() - startedAt));
  };

  run();
  return {
    hold: reason => { holds.add(reason); pause(); },
    release: reason => { holds.delete(reason); run(); },
    stop: () => { pause(); stopped = true; },
    restart: () => { pause(); stopped = false; left = delay; run(); },
    remaining: () => (timer ? Math.max(0, left - (Date.now() - startedAt)) : left),
  };
}

export interface UndoableOptions {
  /** Puts things back. May be async; a rejection shows its message in the line. */
  onUndo: () => void | Promise<void>;
  /** The line's time is up: remove it, or move the row where it now belongs. */
  onExpire: () => void;
  delay?: number;
  /**
   * A countdown kept by the page (src/lib/use-deferred.ts) instead of one of the line's own: the
   * page calls its own expiry when it runs out, even while the line is not on screen (filtered,
   * folded, on another page of the table). The line only holds it (hover, focus), stops it on
   * « Annuler » and runs it again if « Annuler » fails. Fixed for the life of the line.
   */
  countdown?: Countdown;
}

export interface Undoable {
  /** « Annuler » is running. */
  busy: boolean;
  /** Why the last « Annuler » failed; the line then stays another full delay. */
  error: string | null;
  undo: () => Promise<void>;
  hold: (reason: HoldReason) => void;
  release: (reason: HoldReason) => void;
}

/**
 * Runs the countdown of one confirmation line from mount. Give the line a new
 * React `key` for a new action, so its countdown starts again.
 */
export function useUndoable({ onUndo, onExpire, delay = UNDO_DELAY_MS, countdown: shared }: UndoableOptions): Undoable {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const countdown = useRef<Countdown | null>(null);
  const holds = useRef(new Set<HoldReason>());
  const done = useRef(false);
  const latest = useRef({ onUndo, onExpire });
  useEffect(() => { latest.current = { onUndo, onExpire }; });
  const external = useRef(shared);

  /** A new countdown of the whole delay, held for the reasons that still hold. */
  const start = useCallback(() => {
    if (external.current) {
      // The page's countdown keeps its own holds: run it again from the start
      external.current.restart();
      countdown.current = external.current;
      return;
    }
    countdown.current?.stop();
    const c = createCountdown(delay, () => { if (!done.current) { done.current = true; latest.current.onExpire(); } });
    holds.current.forEach(r => c.hold(r));
    countdown.current = c;
  }, [delay]);

  useEffect(() => {
    done.current = false;
    const page = external.current;
    if (page) {
      // Leaving the screen lets the page's countdown run on: only this line's holds go
      countdown.current = page;
      const held = holds.current;
      return () => { held.forEach(r => page.release(r)); held.clear(); countdown.current = null; };
    }
    start();
    return () => { countdown.current?.stop(); countdown.current = null; };
  }, [start]);

  const undo = useCallback(async () => {
    if (busy || done.current) return;
    countdown.current?.stop();
    setBusy(true);
    setError(null);
    try {
      await latest.current.onUndo();
      done.current = true;
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'L’annulation a échoué.');
      // still mounted: the line goes away after a fresh delay
      if (countdown.current) start();
    } finally {
      setBusy(false);
    }
  }, [busy, start]);

  const hold = useCallback((r: HoldReason) => { holds.current.add(r); countdown.current?.hold(r); }, []);
  const release = useCallback((r: HoldReason) => { holds.current.delete(r); countdown.current?.release(r); }, []);

  return { busy, error, undo, hold, release };
}
