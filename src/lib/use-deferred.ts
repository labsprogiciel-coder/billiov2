// Actions that wait for their « Annuler » line (src/components/ConfirmRow.tsx) before they are
// done: « Comptabiliser », « Marquer déclarée », the Coffre's green lines. The countdown of each
// one is kept here, by the page, not by the line: a table only draws the rows that pass its search
// and filter, fall on the current page and belong to an open group, so a line can leave the screen
// while it counts down. Its action must still happen on time (and not wait until the row shows
// again). The line, while on screen, pauses the countdown (hover, focus) and stops it on « Annuler »
// (pass `countdownOf(p)` to ConfirmRow's `countdown`). Leaving the page does not take anything
// back: what is still counting down expires at once.

import { useCallback, useEffect, useRef, useState } from 'react';
import { createCountdown, UNDO_DELAY_MS, type Countdown } from '@/lib/use-undoable';

export interface Deferred<T> {
  /** One per row: starting again on the same key replaces the action that was waiting. */
  key: string;
  /** Changes with each action, for the line's React key. */
  n: number;
  item: T;
}

export interface DeferredQueue<T> {
  /** What is counting down, oldest first. */
  pending: Deferred<T>[];
  /** Starts the countdown of an action; one on the same key is replaced (not done). */
  start: (key: string, item: T) => void;
  /** « Annuler »: the action is dropped, never done. */
  cancel: (d: Deferred<T>) => void;
  /** Does every waiting action now (e.g. the organisation changed). */
  flush: () => void;
  /** The countdown to give the line. */
  countdownOf: (d: Deferred<T>) => Countdown | undefined;
  of: (key: string) => Deferred<T> | undefined;
}

/** `onExpire` runs once per action, when its time is up (or on flush / unmount), never after « Annuler ». */
export function useDeferred<T>(onExpire: (item: T) => void, delay = UNDO_DELAY_MS): DeferredQueue<T> {
  const [pending, setPending] = useState<Deferred<T>[]>([]);
  // The source of truth, so timers and the unmount see the latest list
  const live = useRef(new Map<Deferred<T>, Countdown>());
  const seq = useRef(0);
  const expire = useRef(onExpire);
  useEffect(() => { expire.current = onExpire; });

  const remove = useCallback((d: Deferred<T>): boolean => {
    const c = live.current.get(d);
    if (!c) return false;
    c.stop();
    live.current.delete(d);
    setPending(prev => prev.filter(x => x !== d));
    return true;
  }, []);

  const finish = useCallback((d: Deferred<T>) => {
    if (remove(d)) expire.current(d.item);
  }, [remove]);

  const start = useCallback((key: string, item: T) => {
    for (const d of [...live.current.keys()]) if (d.key === key) remove(d);
    const d: Deferred<T> = { key, n: ++seq.current, item };
    live.current.set(d, createCountdown(delay, () => finish(d)));
    setPending(prev => [...prev, d]);
  }, [delay, finish, remove]);

  const cancel = useCallback((d: Deferred<T>) => { remove(d); }, [remove]);
  const flush = useCallback(() => { [...live.current.keys()].forEach(finish); }, [finish]);
  const countdownOf = useCallback((d: Deferred<T>) => live.current.get(d), []);
  const of = useCallback((key: string) => pending.find(d => d.key === key), [pending]);

  // Leaving the page doesn't take the actions back
  useEffect(() => () => {
    const left = [...live.current.keys()];
    live.current.forEach(c => c.stop());
    live.current.clear();
    // Mounted again (React's strict mode runs effects twice): nothing is left waiting
    setPending([]);
    left.forEach(d => expire.current(d.item));
  }, []);

  return { pending, start, cancel, flush, countdownOf, of };
}
