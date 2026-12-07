// « Accepté / Refusé » on a sent quote, in one click (lot 3): writes the client's
// answer, then gives the caller a green line « DEV-0118 · SOFITEX marqué accepté »
// whose « Annuler » sets the quote back to « Envoyé » (only while it still has
// that answer: a quote invoiced meanwhile stays invoiced).
//
//   const answer = useQuoteAnswer();
//   <IconButton icon="check" label="Accepté" onClick={() => void answer.answer(q, 'accepted')} />
//   {answer.confirmation(q.id) ? answer.renderConfirm(q.id) : …}

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import ConfirmRow from '@/components/ConfirmRow';
import { useApp } from '@/context/AppContext';
import { QuoteStatusChangedError, setQuoteStatus } from '@/lib/api/quotes';
import { quoteAnswerText } from '@/lib/sales-tables';
import type { Quote } from '@/lib/schemas';

export type QuoteAnswer = 'accepted' | 'declined';

export interface QuoteAnswerConfirmation {
  quoteId: string;
  status: QuoteAnswer;
  text: string;
  sub?: string;
  key: number;
}

export interface QuoteAnswerOptions {
  /** Main words of the green line; by default « DEV-0118 · SOFITEX marqué accepté ». A page that
   *  already shows the quote says less: « Marqué accepté ». */
  text?: (quote: Quote, status: QuoteAnswer) => string;
  /** Grey detail of the green line, e.g. « Le bouton « Facturer » apparaît dans 8 s ». */
  sub?: (status: QuoteAnswer) => string | undefined;
  /** The line's time is up: the row can move to its new group. */
  onExpire?: (c: QuoteAnswerConfirmation) => void;
  /** « Annuler » went through: the quote is « Envoyé » again. */
  onUndone?: (c: QuoteAnswerConfirmation) => void;
}

export interface QuoteAnswerFlow {
  /** Records the answer; false when it failed (the error is shown). */
  answer: (quote: Quote, status: QuoteAnswer) => Promise<boolean>;
  /** The quote whose answer is being written. */
  busy: string | null;
  confirmations: QuoteAnswerConfirmation[];
  confirmation: (quoteId: string) => QuoteAnswerConfirmation | undefined;
  renderConfirm: (quoteId: string, opts?: { colSpan?: number; className?: string }) => ReactNode;
}

/** What « Annuler » shows when it fails: ours as is, anything else in plain words. */
export function undoErrorMessage(err: unknown): string {
  return err instanceof QuoteStatusChangedError ? err.message : 'Le devis n’a pas pu être remis en «\u00a0Envoyé\u00a0». Réessayez.';
}

export function useQuoteAnswer(options: QuoteAnswerOptions = {}): QuoteAnswerFlow {
  const { orgId, setQuotes, clientsMap, showToast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [confs, setConfs] = useState<QuoteAnswerConfirmation[]>([]);
  const seq = useRef(0);
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const setStatus = useCallback((id: string, status: Quote['status']) => {
    setQuotes(prev => prev.map(q => (q.id === id ? { ...q, status } : q)));
  }, [setQuotes]);

  const answer = useCallback(async (quote: Quote, status: QuoteAnswer) => {
    if (busy) return false;
    setBusy(quote.id);
    try {
      await setQuoteStatus(orgId, quote.id, status, ['sent']);
      setStatus(quote.id, status);
      const c: QuoteAnswerConfirmation = {
        quoteId: quote.id, status, key: ++seq.current,
        text: latest.current.text?.(quote, status) ?? quoteAnswerText(quote.id, clientsMap[quote.client]?.name ?? quote.client, status),
        sub: latest.current.sub?.(status),
      };
      setConfs(prev => [c, ...prev.filter(x => x.quoteId !== quote.id)]);
      return true;
    } catch (err) {
      console.error('[setQuoteStatus] failed:', err);
      showToast(err instanceof QuoteStatusChangedError ? err.message : 'La réponse du client n’a pas pu être enregistrée. Réessayez.', true);
      return false;
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [busy, orgId, setStatus, clientsMap, showToast]);

  const expire = useCallback((c: QuoteAnswerConfirmation) => {
    setConfs(prev => prev.filter(x => x.key !== c.key));
    latest.current.onExpire?.(c);
  }, []);

  const undo = useCallback(async (c: QuoteAnswerConfirmation) => {
    try {
      await setQuoteStatus(orgId, c.quoteId, 'sent', [c.status]);
    } catch (err) {
      console.error('[setQuoteStatus] undo failed:', err);
      throw new Error(undoErrorMessage(err));
    }
    setStatus(c.quoteId, 'sent');
    setConfs(prev => prev.filter(x => x.key !== c.key));
    latest.current.onUndone?.(c);
  }, [orgId, setStatus]);

  const confirmation = useCallback((quoteId: string) => confs.find(c => c.quoteId === quoteId), [confs]);

  const renderConfirm = useCallback((quoteId: string, opts: { colSpan?: number; className?: string } = {}) => {
    const c = confs.find(x => x.quoteId === quoteId);
    if (!c) return null;
    return <ConfirmRow key={c.key} text={c.text} sub={c.sub} onUndo={() => undo(c)} onExpire={() => expire(c)} colSpan={opts.colSpan} className={opts.className} />;
  }, [confs, undo, expire]);

  return { answer, busy, confirmations: confs, confirmation, renderConfirm };
}
