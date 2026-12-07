import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Quote } from '@/lib/schemas';
import {
  quoteAnswerSub, quoteAnswerText, quoteGroupSummary, quoteLapsed, quoteListFigures, quoteOrder, quoteRowStatus,
  quoteStatusLine, quoteStripItems, quoteUrgency, quoteValidHint,
} from '@/lib/sales-tables';

// Devis, lot 3: urgency groups, the « valide jusqu’au » line, the strip's figures and the Statut card's line.

const TODAY = '2026-12-07';
const NB = ' ';
const q = (id: string, status: Quote['status'], amount: number, valid = '2026-12-20', issued = '2026-11-28'): Quote =>
  ({ id, subject: 'Devis', client: 'c1', issued, valid, expSoon: false, amount, status });

describe('quoteUrgency', () => {
  it('puts accepted first, then unanswered, drafts, and the rest in « Terminés »', () => {
    expect(quoteUrgency(q('a', 'accepted', 1), TODAY)).toBe('invoice');
    expect(quoteUrgency(q('a', 'sent', 1), TODAY)).toBe('waiting');
    expect(quoteUrgency(q('a', 'draft', 1), TODAY)).toBe('draft');
    for (const s of ['invoiced', 'declined', 'expired'] as const) expect(quoteUrgency(q('a', s, 1), TODAY)).toBe('done');
  });
  it('treats a sent quote past its date as expired, but not one expiring today', () => {
    expect(quoteLapsed(q('a', 'sent', 1, '2026-12-06'), TODAY)).toBe(true);
    expect(quoteUrgency(q('a', 'sent', 1, '2026-12-06'), TODAY)).toBe('done');
    expect(quoteRowStatus(q('a', 'sent', 1, '2026-12-06'), TODAY)).toEqual({ label: 'Expiré', tone: 'muted' });
    expect(quoteUrgency(q('a', 'sent', 1, TODAY), TODAY)).toBe('waiting');
    expect(quoteRowStatus(q('a', 'sent', 1), TODAY).label).toBe('Envoyé');
  });
});

describe('quoteOrder', () => {
  it('lists unanswered quotes expiring soonest first, the others as they came', () => {
    const rows = [q('d', 'draft', 1), q('s1', 'sent', 1, '2026-12-11'), q('a', 'accepted', 1), q('s2', 'sent', 1, '2026-12-10')];
    expect(quoteOrder(rows, TODAY).map(r => r.id)).toEqual(['s2', 's1', 'd', 'a']);
  });
});

describe('quoteValidHint', () => {
  it('says when a sent quote expires, in red at 3 days or less', () => {
    expect(quoteValidHint(q('a', 'sent', 1, '2026-12-10'), TODAY)).toEqual({ text: `expire dans 3${NB}j`, urgent: true });
    expect(quoteValidHint(q('a', 'sent', 1, '2026-12-11'), TODAY)).toEqual({ text: `expire dans 4${NB}j`, urgent: false });
    expect(quoteValidHint(q('a', 'sent', 1, TODAY), TODAY)).toEqual({ text: 'expire aujourd’hui', urgent: true });
    expect(quoteValidHint(q('a', 'sent', 1, '2026-12-01'), TODAY)).toEqual({ text: 'expiré', urgent: true });
    expect(quoteValidHint(q('a', 'accepted', 1), TODAY)).toBeNull();
  });
});

describe('quoteGroupSummary', () => {
  it('gives each group its context', () => {
    expect(quoteGroupSummary('invoice', [q('a', 'accepted', 2_300_000), q('b', 'accepted', 1_800_000)]))
      .toBe(`2${NB}devis acceptés · 4${NB}100${NB}000${NB}F${NB}CFA`);
    expect(quoteGroupSummary('waiting', [q('a', 'sent', 600_000)])).toBe(`1${NB}devis · 600${NB}000${NB}F${NB}CFA`);
    expect(quoteGroupSummary('draft', [q('a', 'draft', 1)])).toBe(`1${NB}brouillon`);
    expect(quoteGroupSummary('done', Array.from({ length: 18 }, (_, i) => q(`x${i}`, 'invoiced', 1))))
      .toBe(`18${NB}devis facturés, refusés ou expirés`);
  });
});

describe('quoteListFigures and quoteStripItems', () => {
  const quotes = [
    q('s1', 'sent', 1_400_000, '2026-12-10'), q('s2', 'sent', 600_000, '2026-12-11'), q('s3', 'sent', 1_200_000, '2026-12-30'),
    q('lapsed', 'sent', 999, '2026-12-01'),
    q('a1', 'accepted', 2_300_000), q('a2', 'accepted', 1_800_000),
    q('i1', 'invoiced', 500_000), q('d1', 'declined', 300_000),
    q('dr', 'draft', 950_000, '2026-12-20', TODAY),
    // 100 days ago: the previous 90 days
    q('old', 'invoiced', 1_000_000, '2026-09-10', '2026-08-29'),
  ];
  const f = quoteListFigures(quotes, TODAY);

  it('counts what waits, what is to invoice, the rate and the last 90 days against the 90 before', () => {
    expect(f.waiting).toEqual({ amount: 3_200_000, count: 3, soon: 2 });
    expect(f.toInvoice).toEqual({ amount: 4_100_000, count: 2 });
    // won: a1, a2, i1, old; decided: those + d1 + lapsed
    expect(f.rate).toEqual({ won: 4, decided: 6, percent: 67 });
    expect(f.quoted90.count).toBe(8);
    expect(f.quoted90.previous).toBe(1_000_000);
  });

  it('gives each card its grey line, a change only on « Devisé sur 90 jours »', () => {
    const items = quoteStripItems(f);
    expect(items.map(i => i.label)).toEqual(['En attente de réponse', 'Acceptés à facturer', 'Taux d’acceptation', 'Devisé sur 90 jours']);
    expect(items[0]).toMatchObject({ value: `3,2${NB}M`, note: `3${NB}devis · dont 2 expirent sous 7${NB}j` });
    expect(items[1].note).toBe(`2${NB}devis`);
    expect(items[2]).toMatchObject({ value: `67${NB}%`, note: `sur 6${NB}devis décidés` });
    expect(items[2].delta).toBeUndefined();
    expect(items[3].delta?.tone).toBe('good');
    expect(items[3].note).toBe('vs 90 jours précédents');
  });

  it('says plainly when there is nothing', () => {
    const items = quoteStripItems(quoteListFigures([], TODAY));
    expect(items.map(i => i.note)).toEqual(['Aucun devis en attente', 'Aucun devis à facturer', 'Aucun devis décidé', `0${NB}devis · rien sur les 90${NB}j d’avant`]);
    expect(items[2].value).toBe('—');
    expect(items[3].delta).toBeUndefined();
  });
});

describe('quoteStatusLine', () => {
  // fmtDate leaves the year out for this year's dates
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 7, 10)); });
  afterAll(() => { vi.useRealTimers(); });
  it('says how long it waits and when it expires', () => {
    expect(quoteStatusLine(q('a', 'sent', 1, '2026-12-10', '2026-11-28'), TODAY))
      .toBe(`Émis il y a 9${NB}j · sans réponse · expire dans 3${NB}j (10 décembre)`);
    expect(quoteStatusLine(q('a', 'sent', 1, '2026-12-01', '2026-11-28'), TODAY)).toBe(`Émis il y a 9${NB}j · sans réponse · expiré le 1 décembre`);
    expect(quoteStatusLine(q('a', 'accepted', 1, '2026-12-20', TODAY), TODAY)).toBe('Émis aujourd’hui · accepté · à facturer');
    expect(quoteStatusLine(q('a', 'draft', 1), TODAY)).toBe('Brouillon · pas encore envoyé');
  });
});

describe('the answer’s green line', () => {
  it('names the quote and the client, and where the row goes', () => {
    expect(quoteAnswerText('DEV-0118', 'SOFITEX', 'accepted')).toBe('DEV-0118 · SOFITEX marqué accepté');
    expect(quoteAnswerText('DEV-0118', 'SOFITEX', 'declined')).toBe('DEV-0118 · SOFITEX marqué refusé');
    expect(quoteAnswerSub('accepted', 8)).toBe(`Le bouton «${NB}Facturer${NB}» apparaît dans 8${NB}s`);
    expect(quoteAnswerSub('declined', 8)).toBe(`Rangé dans «${NB}Terminés${NB}» dans 8${NB}s`);
  });
});
