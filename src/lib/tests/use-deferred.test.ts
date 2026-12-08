// @vitest-environment jsdom
// The page's countdowns (use-deferred.ts): each action happens once, on time, whether or not its line
// is on screen; « Annuler » drops it; starting again on a row replaces it; leaving the page does what is left.
import { act, createElement as h, StrictMode, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDeferred, type DeferredQueue } from '@/lib/use-deferred';
import { UNDO_DELAY_MS } from '@/lib/use-undoable';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let q: DeferredQueue<string>;
const done = vi.fn<(item: string) => void>();
function Probe() { q = useDeferred<string>(done); return null; }

beforeEach(() => {
  vi.useFakeTimers();
  done.mockClear();
  host = document.createElement('div');
  root = createRoot(host);
  act(() => { root.render(h(Probe)); });
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

describe('useDeferred', () => {
  it('does the action once its delay is over, and forgets it', () => {
    act(() => q.start('a', 'post a'));
    expect(q.pending.map(d => d.item)).toEqual(['post a']);
    act(() => { vi.advanceTimersByTime(UNDO_DELAY_MS - 1); });
    expect(done).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(done).toHaveBeenCalledWith('post a');
    expect(q.pending).toEqual([]);
    act(() => { vi.advanceTimersByTime(30000); });
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('« Annuler » drops it for good', () => {
    act(() => q.start('a', 'post a'));
    act(() => q.cancel(q.of('a')!));
    act(() => { vi.advanceTimersByTime(30000); });
    expect(done).not.toHaveBeenCalled();
    expect(q.pending).toEqual([]);
  });

  it('a new action on the same row replaces the one waiting, with a new line key', () => {
    act(() => q.start('a', 'post a'));
    const first = q.of('a')!;
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => q.start('a', 'delete a'));
    expect(q.of('a')!.n).not.toBe(first.n);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(done).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(3000); });
    expect(done.mock.calls).toEqual([['delete a']]);
  });

  it('holds while the line holds the countdown', () => {
    act(() => q.start('a', 'post a'));
    const c = q.countdownOf(q.of('a')!)!;
    c.hold('focus');
    act(() => { vi.advanceTimersByTime(60000); });
    expect(done).not.toHaveBeenCalled();
    c.release('focus');
    act(() => { vi.advanceTimersByTime(UNDO_DELAY_MS); });
    expect(done).toHaveBeenCalledWith('post a');
  });

  it('flush does every waiting action now', () => {
    act(() => { q.start('a', 'post a'); q.start('b', 'post b'); });
    act(() => q.flush());
    expect(done.mock.calls).toEqual([['post a'], ['post b']]);
    act(() => { vi.advanceTimersByTime(30000); });
    expect(done).toHaveBeenCalledTimes(2);
  });

  it('leaving the page does what is still waiting, once', () => {
    act(() => q.start('a', 'post a'));
    act(() => root.unmount());
    expect(done.mock.calls).toEqual([['post a']]);
    vi.advanceTimersByTime(30000);
    expect(done).toHaveBeenCalledTimes(1);
    root = createRoot(host);
  });

  it('an action started on mount waits once, also when React runs the effects twice (strict mode)', () => {
    let sq: DeferredQueue<string> | undefined;
    function OnMount() {
      sq = useDeferred<string>(done);
      const { start } = sq;
      useEffect(() => { start('a', 'post a'); }, [start]);
      return null;
    }
    const other = createRoot(document.createElement('div'));
    act(() => { other.render(h(StrictMode, null, h(OnMount))); });
    expect(sq!.pending.map(d => d.key)).toEqual(['a']);
    expect(sq!.countdownOf(sq!.pending[0]!)).toBeDefined();
    act(() => other.unmount());
  });
});
