// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linesAt, plural, quoted, useRecordLines, type RecordLine } from '@/lib/record-lines';
import RecordLines from '@/components/contacts/RecordLines';

// The green « Annuler » lines of a client record (src/lib/record-lines.ts): French quotes with non-breaking spaces,
// one line per spot, « Annuler » running the inverse action.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('record line texts', () => {
  it('quotes with non-breaking spaces inside « »', () => {
    expect(quoted('KOSSI BTP')).toBe('« KOSSI BTP »');
  });
  it('agrees in number', () => {
    expect(plural(1, 'document')).toBe('1 document');
    expect(plural(5, 'document')).toBe('5 documents');
    expect(plural(2, 'bientôt expirée', 'bientôt expirées')).toBe('2 bientôt expirées');
  });
  it('keeps the lines of one spot of one client; « deleted » whichever client shows', () => {
    const l = (clientCode: string, where: string) => ({ id: `${clientCode}${where}`, clientCode, where, text: '', onExpire: () => {} });
    const all: RecordLine[] = [l('KB', 'record'), l('SH', 'record'), l('KB', 'kyb'), l('ZZ', 'deleted')];
    expect(linesAt(all, 'KB', 'record').map(x => x.id)).toEqual(['KBrecord']);
    expect(linesAt(all, 'KB', 'deleted').map(x => x.id)).toEqual(['ZZdeleted']);
    expect(linesAt(undefined, 'KB', 'record')).toEqual([]);
  });
});

describe('useRecordLines', () => {
  let host: HTMLDivElement;
  let root: Root;
  let api: ReturnType<typeof useRecordLines>;
  function Probe() {
    api = useRecordLines();
    return h(RecordLines, { lines: api.lines, clientCode: 'KB', where: 'record' });
  }
  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(h(Probe)));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it('shows the line in place, replaces it on the same spot, and goes away after 8 s', () => {
    act(() => api.push({ clientCode: 'KB', where: 'record', text: 'Premier', onUndo: () => {} }));
    act(() => api.push({ clientCode: 'KB', where: 'record', text: '« KOSSI BTP » mis à jour', sub: 'Fiche client', onUndo: () => {} }));
    expect(Array.from(host.querySelectorAll('.confirm-main')).map(e => e.textContent)).toEqual(['« KOSSI BTP » mis à jour']);
    expect(host.querySelector('.confirm-undo')!.textContent).toBe('Annuler');
    act(() => { vi.advanceTimersByTime(8000); });
    expect(host.querySelector('.confirm-line')).toBeNull();
    expect(api.lines).toEqual([]);
  });

  it('runs the inverse action on « Annuler », and keeps the line with the reason when it fails', async () => {
    const undo = vi.fn().mockRejectedValueOnce(new Error('la fiche n’a pas pu être remise comme avant.')).mockResolvedValueOnce(undefined);
    act(() => api.push({ clientCode: 'KB', where: 'record', text: 'Passé en Inactif', onUndo: undo }));
    await act(async () => { host.querySelector<HTMLButtonElement>('.confirm-undo')!.click(); });
    expect(host.querySelector('.confirm-err')!.textContent).toBe('Annulation impossible : la fiche n’a pas pu être remise comme avant.');
    await act(async () => { host.querySelector<HTMLButtonElement>('.confirm-undo')!.click(); });
    expect(undo).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.confirm-line')).toBeNull();
  });
});
