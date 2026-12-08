// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConfirmRow from '@/components/ConfirmRow';
import { createCountdown, UNDO_DELAY_MS, useUndoable, type Undoable, type UndoableOptions } from '@/lib/use-undoable';

// The « Annuler » line: 8 s, paused while hovered or focused, stopped by an undo.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('createCountdown', () => {
  it('calls onDone once after the delay', () => {
    const done = vi.fn();
    createCountdown(8000, done);
    vi.advanceTimersByTime(7999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('pauses while any reason holds it, then runs only the time left', () => {
    const done = vi.fn();
    const c = createCountdown(8000, done);
    vi.advanceTimersByTime(3000);
    c.hold('hover');
    c.hold('focus');
    vi.advanceTimersByTime(60000);
    expect(c.remaining()).toBe(5000);
    c.release('hover');
    vi.advanceTimersByTime(60000);
    expect(done).not.toHaveBeenCalled();
    c.release('focus');
    vi.advanceTimersByTime(4999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('restart runs the whole delay again, even once stopped, still held', () => {
    const done = vi.fn();
    const c = createCountdown(8000, done);
    vi.advanceTimersByTime(5000);
    c.stop();
    c.hold('hover');
    c.restart();
    vi.advanceTimersByTime(60000);
    expect(done).not.toHaveBeenCalled();
    c.release('hover');
    vi.advanceTimersByTime(7999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('never fires once stopped', () => {
    const done = vi.fn();
    const c = createCountdown(8000, done);
    c.stop();
    c.release('hover');
    vi.advanceTimersByTime(20000);
    expect(done).not.toHaveBeenCalled();
  });
});

describe('useUndoable', () => {
  let host: HTMLDivElement;
  let root: Root;
  let api: Undoable;
  function Probe(props: UndoableOptions) { api = useUndoable(props); return null; }
  const mount = (props: UndoableOptions) => act(() => { root.render(h(Probe, props)); });

  beforeEach(() => { host = document.createElement('div'); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); });

  it('expires after 8 s', () => {
    const onExpire = vi.fn();
    mount({ onUndo: vi.fn(), onExpire });
    act(() => { vi.advanceTimersByTime(UNDO_DELAY_MS - 1); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('does not expire while hovered', () => {
    const onExpire = vi.fn();
    mount({ onUndo: vi.fn(), onExpire });
    act(() => { api.hold('hover'); vi.advanceTimersByTime(30000); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { api.release('hover'); vi.advanceTimersByTime(UNDO_DELAY_MS); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('undoes, shows busy meanwhile, and then never expires', async () => {
    const onExpire = vi.fn();
    let finish!: () => void;
    const onUndo = vi.fn(() => new Promise<void>(r => { finish = r; }));
    mount({ onUndo, onExpire });
    let pending!: Promise<void>;
    act(() => { pending = api.undo(); });
    expect(api.busy).toBe(true);
    await act(async () => { finish(); await pending; });
    expect(api.busy).toBe(false);
    expect(api.error).toBeNull();
    act(() => { vi.advanceTimersByTime(30000); });
    expect(onExpire).not.toHaveBeenCalled();
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it('keeps the line with the error when the undo fails, and lets it be tried again', async () => {
    const onExpire = vi.fn();
    const onUndo = vi.fn().mockRejectedValueOnce(new Error('Paiement déjà rapproché')).mockResolvedValueOnce(undefined);
    mount({ onUndo, onExpire });
    act(() => { vi.advanceTimersByTime(UNDO_DELAY_MS - 1000); });
    await act(async () => { await api.undo(); });
    expect(api.error).toBe('Paiement déjà rapproché');
    act(() => { vi.advanceTimersByTime(UNDO_DELAY_MS - 1); });
    expect(onExpire).not.toHaveBeenCalled();
    await act(async () => { await api.undo(); });
    expect(api.error).toBeNull();
    expect(onUndo).toHaveBeenCalledTimes(2);
    act(() => { vi.advanceTimersByTime(30000); });
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('goes away a full delay after a failed undo, still paused while hovered', async () => {
    const onExpire = vi.fn();
    mount({ onUndo: vi.fn().mockRejectedValue(new Error('Trop tard')), onExpire });
    act(() => { api.hold('hover'); });
    await act(async () => { await api.undo(); });
    act(() => { vi.advanceTimersByTime(30000); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { api.release('hover'); vi.advanceTimersByTime(UNDO_DELAY_MS - 1); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe('useUndoable with the page’s countdown', () => {
  let host: HTMLDivElement;
  let root: Root;
  let api: Undoable;
  function Probe(props: UndoableOptions) { api = useUndoable(props); return null; }
  const mount = (props: UndoableOptions) => act(() => { root.render(h(Probe, props)); });
  beforeEach(() => { host = document.createElement('div'); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); });

  it('holds it while hovered, and lets it run on once the line leaves the screen', () => {
    const done = vi.fn();
    const onExpire = vi.fn();
    const countdown = createCountdown(UNDO_DELAY_MS, done);
    mount({ onUndo: vi.fn(), onExpire, countdown });
    act(() => { api.hold('hover'); vi.advanceTimersByTime(30000); });
    expect(done).not.toHaveBeenCalled();
    // The row is filtered out while hovered: the line goes, its hold with it
    act(() => root.unmount());
    root = createRoot(host);
    vi.advanceTimersByTime(UNDO_DELAY_MS);
    expect(done).toHaveBeenCalledTimes(1);
    // the page expires the action, not the line
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('stops it on « Annuler », and runs it again from the start if « Annuler » fails', async () => {
    const done = vi.fn();
    const countdown = createCountdown(UNDO_DELAY_MS, done);
    mount({ onUndo: vi.fn().mockRejectedValueOnce(new Error('Trop tard')).mockResolvedValueOnce(undefined), onExpire: vi.fn(), countdown });
    act(() => { vi.advanceTimersByTime(UNDO_DELAY_MS - 1000); });
    await act(async () => { await api.undo(); });
    expect(api.error).toBe('Trop tard');
    act(() => { vi.advanceTimersByTime(UNDO_DELAY_MS - 1); });
    expect(done).not.toHaveBeenCalled();
    await act(async () => { await api.undo(); });
    act(() => { vi.advanceTimersByTime(30000); });
    expect(done).not.toHaveBeenCalled();
  });
});

describe('<ConfirmRow>', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('renders a status row over every column with an « Annuler » button', () => {
    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    table.append(tbody);
    host.append(table);
    const r = createRoot(tbody);
    act(() => { r.render(h(ConfirmRow, { text: 'Paiement enregistré', sub: 'FACT-2026-0031', colSpan: 6, onUndo: vi.fn(), onExpire: vi.fn() })); });
    expect(tbody.querySelector('tr.confirm-row > td')?.getAttribute('colspan')).toBe('6');
    const line = tbody.querySelector('.confirm-line')!;
    expect(line.textContent).toContain('Paiement enregistré');
    expect(line.querySelector('.confirm-sub')?.textContent).toBe('FACT-2026-0031');
    // the live region is in the page empty, then filled, so screen readers read it out
    const live = line.querySelector('[role="status"]')!;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('');
    act(() => { vi.advanceTimersByTime(0); });
    expect(live.textContent).toBe('Paiement enregistré · FACT-2026-0031');
    expect(line.querySelector('button')?.textContent).toBe('Annuler');
    act(() => r.unmount());
  });

  it('pauses while focused, and shows a failed undo in the line', async () => {
    const onExpire = vi.fn();
    const onUndo = vi.fn().mockRejectedValue(new Error('Hors ligne'));
    act(() => { root.render(h(ConfirmRow, { text: 'Relance envoyée', onUndo, onExpire })); });
    const line = host.querySelector<HTMLElement>('.confirm-line.confirm-block')!;
    const btn = line.querySelector('button')!;
    act(() => { btn.focus(); vi.advanceTimersByTime(30000); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { btn.blur(); vi.advanceTimersByTime(UNDO_DELAY_MS); });
    expect(onExpire).toHaveBeenCalledTimes(1);

    act(() => { root.render(h(ConfirmRow, { key: 'again', text: 'Relance envoyée', onUndo, onExpire })); });
    await act(async () => { host.querySelector('button')!.click(); await Promise.resolve(); });
    expect(host.querySelector('.confirm-err')?.textContent).toBe('Annulation impossible : Hors ligne');
    expect(host.querySelector('button')?.hasAttribute('disabled')).toBe(false);
  });
});
