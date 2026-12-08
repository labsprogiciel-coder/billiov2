// The green « Annuler » lines of a client record (src/components/ConfirmRow.tsx), shown in place on the line or the
// section an action changed: « Modifier le client », « Reprendre la pièce », « Garder la fiche », « Passer en
// Inactif », « Supprimer », and the actions on the KYB pieces. No floating toast (toasts are for errors only).
// Each line belongs to one client and one spot of its record (`where`):
//   'record'      the top of the record (edit saved, passed to Inactif)
//   'deleted'     the top of the panel, whichever client shows (the client is gone from the list)
//   'kyb'         the « Pièces KYB » section
//   'fact:<id>'   one fact line of « Identité », « Fiscal et social », « Contact » (src/lib/client-facts.ts)

import { useCallback, useRef, useState, type ReactNode } from 'react';
import type { Countdown } from '@/lib/use-undoable';

export const NBSP = '\u00a0';

/** Where a KYB piece's line shows when the caller names no spot: the « Pièces KYB » section. */
export const KYB_LINES_AT = 'kyb';

/** « KOSSI BTP » with non-breaking spaces inside the guillemets. */
export function quoted(text: string): string {
  return `«${NBSP}${text}${NBSP}»`;
}

/** « 1 document », « 5 documents ». */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n}${NBSP}${n > 1 ? many : one}`;
}

export interface RecordLine {
  /** React key: new for each action. */
  id: string;
  clientCode: string;
  where: string;
  text: ReactNode;
  sub?: ReactNode;
  /** Takes the action back; throws to show why it could not. */
  onUndo?: () => void | Promise<void>;
  onExpire: () => void;
  /** Kept by the page when the action itself waits for the line (src/lib/use-deferred.ts). */
  countdown?: Countdown;
}

/** The spot of a fact line, for its « Annuler » lines. */
export const factSpot = (rowId: string) => `fact:${rowId}`;

export type NewRecordLine = Omit<RecordLine, 'id' | 'onExpire'>;

/** The lines on one spot of one client's record. */
export function linesAt(lines: readonly RecordLine[] | undefined, clientCode: string | undefined, where: string): RecordLine[] {
  return (lines ?? []).filter(l => l.where === where && (where === 'deleted' || l.clientCode === clientCode));
}

/**
 * Lines of actions already done (the undo runs the inverse action). A new action on the same spot of the same client
 * replaces the line there.
 */
export function useRecordLines(): { lines: RecordLine[]; push: (line: NewRecordLine) => void; clear: () => void } {
  const [lines, setLines] = useState<RecordLine[]>([]);
  const seq = useRef(0);
  const push = useCallback((line: NewRecordLine) => {
    const id = `${line.clientCode}:${line.where}:${++seq.current}`;
    const remove = () => setLines(prev => prev.filter(l => l.id !== id));
    const undo = line.onUndo;
    const next: RecordLine = {
      ...line, id, onExpire: remove,
      onUndo: undo && (async () => { await undo(); remove(); }),
    };
    setLines(prev => [...prev.filter(l => !(l.clientCode === line.clientCode && l.where === line.where)), next]);
  }, []);
  const clear = useCallback(() => setLines([]), []);
  return { lines, push, clear };
}
