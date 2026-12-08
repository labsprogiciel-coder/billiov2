// Fiscalité. Lot 4 (board « Comptabilité », Proposé): the deadlines « À déclarer »
// (late ones first, then those due within 45 days) come right under the figures,
// each with its computation (collectée − déductible), its « J-n », its amount and a
// « Marquer déclarée » button: the row turns into a green line with « Annuler » for
// 8 s, then moves to « Déjà déclarées ». The other deadlines are folded. The
// calendar itself lives in src/lib/tax-calendar.ts (shared with the top bar's badge).
// The marks are the organisation's (table tax_declarations, src/lib/tax-declarations.ts):
// read with the page, written once the 8 s are over (nothing is sent on « Annuler »).
// Only the roles that post (owner, admin, accountant) see « Marquer déclarée » and
// « Remettre à déclarer »; a mark that can't be read or kept says so above the table.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Icon from '@/components/Icon';
import { PageSkeleton } from '@/components/SkeletonLoader';
import JournalBadge from '@/components/accounting/JournalBadge';
import DataTable, { SummaryStrip, type Column, type RowGroup } from '@/components/DataTable';
import IconBar from '@/components/IconBar';
import ConfirmRow from '@/components/ConfirmRow';
import { fmt } from '@/lib/accounting-data';
import { useTaxData } from '@/lib/accounting-hooks';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { calculateTVA, calculateIS, isRegimeCaducite, isFirstFiscalYear } from '@/lib/tax-bf';
import { exerciseYear, monthLabel } from '@/lib/period';
import { isOpeningEntry } from '@/lib/ledger';
import { todayISO as localToday } from '@/lib/invoice-status';
import { UNDO_DELAY_MS } from '@/lib/use-undoable';
import { useDeferred, type Deferred } from '@/lib/use-deferred';
import { postedAmounts, revenueAmounts, taxStripItems } from '@/lib/tax-strip';
import {
  MONTH_FR, buildTaxLines, ddmm, deadlineDetail, declaredSub, declaredText, dueCountdown, monthlyVat, orgRegimeToMeta,
  lateSplit, sumPostedCredit, sumPostedCreditPrefix, sumPostedDebit, sumPostedDebitPrefix, taxCalendar, toDeclare, withheldIn,
  type DeclaredMark, type DeclaredMarks, type Deadline,
} from '@/lib/tax-calendar';
import { loadDeclared, markDeclared, unmarkDeclared } from '@/lib/tax-declarations';
import Page from '@/components/Page';
import './TaxPage.css';

const SECONDS = Math.round(UNDO_DELAY_MS / 1000);
const NBSP = '\u00a0';

/**
 * A « Marquer déclarée » (or « Remettre à déclarer ») counting down its 8 s before it is kept, with the
 * organisation it was made in (kept there even if the organisation changes meanwhile).
 */
interface PendingMark { kind: 'mark' | 'unmark'; deadline: Deadline; on: string; orgId: string; previous?: DeclaredMark }

/** Why a mark was not kept, for the line above the table. */
function markErrorMessage(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (e?.code === '42501') return 'votre rôle ne permet pas de marquer les déclarations.';
  if (typeof e?.message === 'string' && /failed to fetch|network/i.test(e.message)) return 'connexion impossible, réessayez.';
  return 'réessayez dans un instant.';
}

/** The table's order: what waits, then the rest by date, then the declared ones. */
function deadlineRows(deadlines: Deadline[]): Deadline[] {
  return [
    ...toDeclare(deadlines),
    ...deadlines.filter(d => d.status === 'upcoming'),
    ...deadlines.filter(d => d.status === 'declared'),
  ];
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function TaxPage() {
  const { data, loading } = useTaxData();
  const { orgSettings, orgId, showToast }  = useApp();
  const { postable } = usePermissions();

  // The organisation's marks: null while they are read
  const [declared, setDeclared] = useState<DeclaredMarks | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // A mark that could not be kept (shown above the table)
  const [failure, setFailure] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const currentOrg = useRef(orgId);
  useEffect(() => { currentOrg.current = orgId; }, [orgId]);
  // A mark kept after the page was left (or for the organisation left) reports its failure in the
  // app's toast, which outlives the page
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const toast = useRef(showToast);
  useEffect(() => { toast.current = showToast; }, [showToast]);
  useEffect(() => {
    let alive = true;
    setDeclared(null);
    setLoadFailed(false);
    setFailure(null);
    loadDeclared(orgId, { canPost: postable }).then(
      marks => { if (alive) setDeclared(marks); },
      () => { if (alive) { setDeclared({}); setLoadFailed(true); } },
    );
    return () => { alive = false; };
  }, [orgId, postable, reload]);

  // « Marquer déclarée »: sent once the green line's 8 s are over, never on « Annuler ». The page
  // shows it at once, and puts the row back as it was if the database refuses it.
  const keep = useCallback((p: PendingMark) => {
    const { key, label, amount } = p.deadline;
    const set = (mark: DeclaredMark | undefined) => {
      // Another organisation's marks are not this page's
      if (p.orgId !== currentOrg.current) return;
      setDeclared(prev => {
        if (!prev) return prev;
        const { [key]: _old, ...rest } = prev;
        void _old;
        return mark ? { ...rest, [key]: mark } : rest;
      });
    };
    const write = p.kind === 'mark'
      ? markDeclared(p.orgId, key, { on: p.on, amount, label })
      : unmarkDeclared(p.orgId, key);
    set(p.kind === 'mark' ? { on: p.on, amount } : undefined);
    write.catch((err: unknown) => {
      const message = p.kind === 'mark'
        ? `${label} n’a pas pu être marquée déclarée : ${markErrorMessage(err)}`
        : `${label} n’a pas pu être remise à déclarer : ${markErrorMessage(err)}`;
      // Page left, or another organisation shown: nothing on screen to put back, the toast says it
      if (!mounted.current || p.orgId !== currentOrg.current) { toast.current(message, true); return; }
      set(p.kind === 'mark' ? undefined : p.previous);
      setFailure(message);
    });
  }, []);
  // The countdowns are the page's (use-deferred.ts): a mark whose row is folded away, or the
  // page left, is still kept on time
  const queue = useDeferred<PendingMark>(keep);
  // Switching organisation keeps what was counting down, each under its own organisation
  const { flush } = queue;
  useEffect(() => () => flush(), [orgId, flush]);

  if (loading || !declared) return <PageSkeleton section={{ icon: 'percentage', label: 'Comptabilité' }} title="Fiscalité" variant="accounting" rows={6} />;

  const allEntries = data?.entries ?? [];
  const journals = data?.journals ?? {};

  const { regime, meta } = orgRegimeToMeta(orgSettings.taxRegime);
  const creationDate = orgSettings.businessCreationDate || undefined;
  const EXERCISE_YEAR = exerciseYear();
  // Totals cover this exercise only; earlier years' entries stay out of them
  const entriesOf = (y: number) => allEntries.filter(e => e.date.startsWith(`${y}-`));
  const entries   = entriesOf(EXERCISE_YEAR);
  const firstYear    = isFirstFiscalYear(creationDate, EXERCISE_YEAR);
  const { canInvoiceTVA, declarations } = meta;

  // ── TVA ──────────────────────────────────────────────────────────────────
  const taxLines   = buildTaxLines(entries);
  const collected  = taxLines.filter(l => l.type === 'collected').reduce((s, l) => s + l.tvaAmount, 0);
  const deductible = taxLines.filter(l => l.type === 'deductible').reduce((s, l) => s + l.tvaAmount, 0);
  // 4449 = TVA retenue par clients assujettis (already remitted to DGI by the client)
  const alreadyWithheld = sumPostedDebit(entries.filter(e => !isOpeningEntry(e)), '4449');
  const netDue     = collected - deductible - alreadyWithheld;
  const collectedLines  = taxLines.filter(l => l.type === 'collected');
  const deductibleLines = taxLines.filter(l => l.type === 'deductible');

  // Sanity check: verify collectée amount matches calculateTVA on its declared HT base
  const tvaCheck = collectedLines.every(l =>
    Math.abs(calculateTVA(l.htBase, l.tvaRate === 0.10) - l.tvaAmount) <= 1
  );

  // ── IUTS / TPA / Soutien Patriotique from payroll journal entries ────────
  const iutsAmount = sumPostedCredit(entries, '4421');
  const tpaAmount  = sumPostedCredit(entries, '4423');
  // 4422 = Soutien Patriotique (1% sur salaires nets)
  const spAmount   = sumPostedCredit(entries, '4422');
  // 4091 = Retenue services opérée par le client (20-25% sur prestations)
  const retServices = sumPostedDebit(entries, '4091');

  // ── IS estimate from period P&L ───────────────────────────────────────────
  const periodRevenue  = sumPostedCreditPrefix(entries, '7');
  const periodExpenses = sumPostedDebitPrefix(entries, '6');
  const taxableProfit  = periodRevenue - periodExpenses;

  const isEstimateFor = (profit: number, y: number) => calculateIS({
    taxableProfit: profit,
    regime:        regime === 'RNI' ? 'RNI' : 'RSI',
    creationDate,
    isAdherentCGA: false,
    taxYear:       y,
  });
  const isEstimate = isEstimateFor(taxableProfit, EXERCISE_YEAR);

  // ── Caducité watch ────────────────────────────────────────────────────────
  const ytdCA         = periodRevenue; // rough proxy: period revenue credits
  const caduciteAlert = isRegimeCaducite(regime, ytdCA, creationDate, EXERCISE_YEAR);

  // ── Fiscal calendar (src/lib/tax-calendar.ts) ───────────────────────────
  const today = localToday();
  const rules = { regime, canInvoiceTVA, declarations };
  const prevYear    = EXERCISE_YEAR - 1;
  const prevEntries = entriesOf(prevYear);
  const deadlines: Deadline[] = taxCalendar({
    year: EXERCISE_YEAR,
    today,
    declared,
    current: { ...rules, vat: monthlyVat(taxLines, allEntries, EXERCISE_YEAR), isEstimate },
    previous: {
      ...rules,
      vat: monthlyVat(buildTaxLines(prevEntries), allEntries, prevYear),
      isEstimate: isEstimateFor(sumPostedCreditPrefix(prevEntries, '7') - sumPostedDebitPrefix(prevEntries, '6'), prevYear),
    },
  });

  // ── Figures: the same band as Journaux and Coffre, each with its change and « sur quoi » ──
  const { late, older } = lateSplit(deadlines, today);
  const strip = taxStripItems({
    today, year: EXERCISE_YEAR, canInvoiceTVA,
    taxLines: buildTaxLines(allEntries),
    withheld: postedAmounts(allEntries, ['4449'], 'd'),
    collected, deductible, netDue,
    collectedCount: collectedLines.length, deductibleCount: deductibleLines.length,
    revenue: revenueAmounts(allEntries), periodRevenue,
    isEstimate, taxableProfit,
    payroll: postedAmounts(allEntries, ['4421', '4422', '4423']),
    iuts: iutsAmount, tpa: tpaAmount, sp: spAmount,
    late, olderUnmarked: older,
    pending: deadlines.filter(d => d.status === 'pending'),
    nextUpcoming: deadlines.find(d => d.status === 'upcoming'),
  });

  // ── Échéances: « À déclarer » first, the others folded, the declared ones last ──
  const rows = deadlineRows(deadlines);
  const pendingOf = queue.of;
  const start = (kind: PendingMark['kind'], d: Deadline) => {
    setFailure(null);
    queue.start(d.key, { kind, deadline: d, on: today, orgId, previous: declared[d.key] });
  };
  const upcomingCount = deadlines.filter(d => d.status === 'upcoming').length;
  const groups: RowGroup<Deadline>[] = [
    { key: 'todo', label: 'À déclarer', match: d => d.status === 'overdue' || d.status === 'pending', summary: () => 'retards puis échéances à moins de 45 j' },
    {
      key: 'upcoming', label: `${upcomingCount} ${upcomingCount === 1 ? 'autre échéance' : 'autres échéances'} à venir`,
      match: d => d.status === 'upcoming', collapsed: true, foldedNote: upcomingCount === 1 ? 'repliée' : 'repliées',
    },
    {
      key: 'declared', label: 'Déjà déclarées', match: d => d.status === 'declared', collapsed: true, foldedNote: 'repliées',
      summary: list => `${list.length}${NBSP}${list.length === 1 ? 'déclaration' : 'déclarations'}`,
    },
  ];

  // The green line covers its row (see TaxPage.css): the cells stay under it, hidden, so the columns keep their widths
  const confirmCell = (q: Deferred<PendingMark>) => (
    <>
      <span className="tax-confirm-space" aria-hidden="true" />
      <div className="tax-confirm">
        <ConfirmRow
          key={q.n}
          text={q.item.kind === 'mark' ? declaredText(q.item.deadline, q.item.on) : `${q.item.deadline.label} remise à déclarer`}
          sub={q.item.kind === 'mark' ? declaredSub(SECONDS) : `Revient dans «${NBSP}À déclarer${NBSP}» dans ${SECONDS}${NBSP}s`}
          countdown={queue.countdownOf(q)}
          onUndo={() => queue.cancel(q)}
          onExpire={() => {}}
        />
      </div>
    </>
  );
  const cover = (cell: (d: Deadline) => ReactNode) => (d: Deadline) => (pendingOf(d.key)
    ? <span className="tax-covered" aria-hidden="true">{cell(d)}</span>
    : cell(d));
  const columns: Column<Deadline>[] = [
    {
      key: 'label', header: 'Échéance',
      cell: d => {
        const p = pendingOf(d.key);
        if (p) return confirmCell(p);
        const mark = declared[d.key];
        return (
          <span className="tax-two">
            <span className="tax-cell"><b>{d.label}</b></span>
            <span className="tax-cell tax-sub">{mark ? `déclarée le ${ddmm(mark.on)} · ${deadlineDetail(d)}` : deadlineDetail(d)}</span>
          </span>
        );
      },
    },
    {
      key: 'due', header: 'Date limite', width: '130px',
      cell: cover(d => (
        <span className={`tax-due ${d.status}`}>
          {ddmm(d.date)}{d.status !== 'declared' && <> · {dueCountdown(d.date, today)}</>}
        </span>
      )),
    },
    { key: 'amount', header: 'Montant (F CFA)', align: 'right', width: '140px', cell: cover(d => <b className="tax-num">{fmt(d.amount)}</b>) },
    {
      key: 'next', header: <span className="sr-only">Suite</span>, width: '190px',
      cell: cover(d => {
        // Owner, admin, accountant (the database refuses the others)
        if (!postable) return null;
        if (d.status === 'declared') {
          return (
            <span className="tax-next">
              <IconBar label={`Actions pour ${d.label}`} actions={[{ key: 'undo', icon: 'circle-x', label: 'Remettre à déclarer', onClick: () => start('unmark', d) }]} />
            </span>
          );
        }
        return (
          <span className="tax-next">
            <button type="button" className="btn btn-sm" onClick={() => start('mark', d)} aria-label={`Marquer déclarée : ${d.label}`}>Marquer déclarée</button>
          </span>
        );
      }),
    },
  ];

  return (
    <Page
      section={{ icon: 'percentage', label: 'Comptabilité' }}
      title={<>
        Fiscalité
        <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 700, padding: '2px 9px', borderRadius: 20, background: meta.isBg, color: meta.isColor, letterSpacing: 0.3 }}>
          {meta.label}
        </span>
        {caduciteAlert && (
          <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 700, padding: '2px 9px', borderRadius: 20, background: 'var(--status-late-tint)', color: 'var(--status-late)' }}>
            ⚠ Seuil dépassé — notifier la DGI sous 30 j
          </span>
        )}
      </>}
      documentTitle="Fiscalité"
      titleStyle={{ display: 'flex', alignItems: 'center', gap: 10 }}
      subtitle={<>
        Obligations fiscales · {monthLabel()}
        {declarations && <> · Déclarations <strong>{declarations === 'monthly' ? 'mensuelles' : 'trimestrielles'}</strong></>}
      </>}
      actions={<>
        <span className="period-pill"><span className="dot" />Exercice {exerciseYear()} · ouvert</span>
      </>}
    >

        <SummaryStrip items={strip} />

        {/* Échéances (lot 4): what is late or due within 45 days, right under the figures */}
        <section className="tax-deadlines" aria-labelledby="tax-deadlines-title">
          <h2 id="tax-deadlines-title" className="tax-deadlines-title">
            <Icon name="calendar" size={15} ariaHidden />Échéances fiscales · {meta.label}
          </h2>
          {loadFailed && (
            <div className="tax-failure" role="alert">
              <Icon name="alert-triangle" size={15} ariaHidden />
              <span>Les déclarations déjà marquées n’ont pas pu être lues : les échéances s’affichent sans elles.</span>
              <button type="button" className="confirm-undo" onClick={() => setReload(r => r + 1)}>Réessayer</button>
            </div>
          )}
          {failure && (
            <div className="tax-failure" role="alert">
              <Icon name="alert-triangle" size={15} ariaHidden />
              <span>{failure}</span>
              <button type="button" className="confirm-undo" onClick={() => setFailure(null)}>Fermer</button>
            </div>
          )}
          <DataTable
            caption="Échéances fiscales"
            rows={rows}
            rowKey={d => d.key}
            rowLabel={d => d.label}
            noun={{ one: 'échéance', many: 'échéances' }}
            columns={columns}
            groups={groups}
            pageSize={100}
            emptyMessage="Aucune échéance pour ce régime."
          />
        </section>

        {/* TVA month by month (PRO-180) — only when VAT is charged */}
        {canInvoiceTVA && (() => {
          const months = Array.from({ length: 12 }, (_, i) => {
            const prefix = `${EXERCISE_YEAR}-${String(i + 1).padStart(2, '0')}`;
            const c = collectedLines.filter(l => l.date.startsWith(prefix)).reduce((s, l) => s + l.tvaAmount, 0);
            const d = deductibleLines.filter(l => l.date.startsWith(prefix)).reduce((s, l) => s + l.tvaAmount, 0);
            return { label: MONTH_FR[i], c, d, net: c - d - withheldIn(entries, prefix) };
          }).filter((m, i) => m.c || m.d || i < new Date().getMonth() + 1 || EXERCISE_YEAR < new Date().getFullYear());
          return (
            <div style={{ background: 'var(--color-background-primary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)', boxShadow: 'var(--shadow-sm)', overflow: 'hidden', marginBottom: 20 }}>
              <div style={{ padding: '13px 18px', borderBottom: '0.5px solid var(--color-border-tertiary)', fontWeight: 700, fontSize: 'var(--fs-sm)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon name="calendar" size={15} />TVA par mois · Exercice {EXERCISE_YEAR}
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-sm)' }}>
                <thead><tr style={{ background: 'var(--color-background-secondary)', color: 'var(--color-text-secondary)', fontSize: 'var(--fs-2xs)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  <th style={{ textAlign: 'left', padding: '8px 18px' }}>Mois</th><th style={{ textAlign: 'right', padding: '8px 12px' }}>Collectée (443)</th><th style={{ textAlign: 'right', padding: '8px 12px' }}>Déductible (445)</th><th style={{ textAlign: 'right', padding: '8px 18px' }} title="Collectée − déductible − TVA retenue par les clients (4449)">Nette</th>
                </tr></thead>
                <tbody>
                  {months.map(m => (
                    <tr key={m.label} style={{ borderTop: '0.5px solid var(--color-border-tertiary)' }}>
                      <td style={{ padding: '7px 18px', textTransform: 'capitalize' }}>{m.label}</td>
                      <td className="mono" style={{ textAlign: 'right', padding: '7px 12px' }}>{m.c ? fmt(m.c) : '—'}</td>
                      <td className="mono" style={{ textAlign: 'right', padding: '7px 12px' }}>{m.d ? fmt(m.d) : '—'}</td>
                      <td className="mono" style={{ textAlign: 'right', padding: '7px 18px', fontWeight: 700, color: m.net < 0 ? 'var(--pos)' : undefined }}>{m.net ? `${m.net < 0 ? 'crédit ' : ''}${fmt(Math.abs(m.net))}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })()}

        {/* TVA section — only for RNI */}
        {canInvoiceTVA ? (
          <div style={{ background: 'var(--color-background-primary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)', boxShadow: 'var(--shadow-sm)', overflow: 'hidden', marginBottom: 20 }}>
            <div style={{ padding: '13px 18px', borderBottom: '0.5px solid var(--color-border-tertiary)', fontWeight: 700, fontSize: 'var(--fs-sm)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="receipt" size={15} />Détail TVA · Exercice {EXERCISE_YEAR}
              <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 700, padding: '2px 9px', borderRadius: 20, background: 'var(--brand-tint)', color: 'var(--brand)' }}>
                  Formulaire CA3 · eSINTAX
                </span>
                {!tvaCheck && (
                  <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 700, padding: '2px 9px', borderRadius: 20, background: 'var(--status-partial-tint)', color: 'var(--status-partial)' }}>
                    Incohérence taux détectée
                  </span>
                )}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '80px 70px 1fr 100px 110px 60px 110px', gap: 12, padding: '9px 18px', background: 'var(--color-background-secondary)', borderBottom: '0.5px solid var(--color-border-tertiary)' }}>
              {['Date', 'Journal', 'Libellé', 'Taux', 'Base HT', 'TVA', 'Type'].map((h, i) => (
                <div key={i} style={{ fontSize: 'var(--fs-2xs)', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: 0.6, textAlign: i >= 3 ? 'right' : 'left' }}>{h}</div>
              ))}
            </div>

            {taxLines.map((l, i) => {
              const j = journals[l.journal];
              const isCollected = l.type === 'collected';
              return (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: '80px 70px 1fr 100px 110px 60px 110px', gap: 12, padding: '11px 18px', borderTop: '0.5px solid var(--color-border-tertiary)', alignItems: 'center', fontSize: 'var(--fs-sm)' }}>
                  <span style={{ color: 'var(--color-text-secondary)' }}>{l.date.slice(5)}</span>
                  {j ? <JournalBadge journal={j} /> : <span>{l.journal}</span>}
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.label}</span>
                  <span className="mono" style={{ textAlign: 'right', color: 'var(--color-text-secondary)', fontSize: 'var(--fs-xs)' }}>{(l.tvaRate * 100).toFixed(0)}%</span>
                  <span className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(l.htBase)}</span>
                  <span className="mono" style={{ textAlign: 'right', fontWeight: 700, color: isCollected ? 'var(--pos)' : 'var(--status-partial)' }}>
                    {/* Net effect on the VAT due: a sale adds, a credit note or a purchase takes off */}
                    {(isCollected ? l.tvaAmount : -l.tvaAmount) < 0 ? '−' : '+'}{fmt(Math.abs(l.tvaAmount))}
                  </span>
                  <div style={{ textAlign: 'right' }}>
                    <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 700, padding: '2px 8px', borderRadius: 20, background: isCollected ? 'var(--status-paid-tint)' : 'var(--status-partial-tint)', color: isCollected ? 'var(--status-paid)' : 'var(--status-partial)' }}>
                      {isCollected ? 'Collectée' : 'Déductible'}
                    </span>
                  </div>
                </div>
              );
            })}

            {alreadyWithheld > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: '80px 70px 1fr 100px 110px 60px 110px', gap: 12, padding: '11px 18px', borderTop: '0.5px solid var(--color-border-tertiary)', background: 'var(--color-background-secondary)', alignItems: 'center', fontSize: 'var(--fs-sm)', color: 'var(--color-text-secondary)' }}>
                <span /><span />
                <span>4449 — Ret. TVA versée par clients</span>
                <span /><span />
                <span className="mono" style={{ textAlign: 'right', color: 'var(--pos)' }}>−{fmt(alreadyWithheld)}</span>
                <span style={{ textAlign: 'right' }}><span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: 'var(--status-paid-tint)', color: 'var(--status-paid)' }}>Déjà versé</span></span>
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '80px 70px 1fr 100px 110px 60px 110px', gap: 12, padding: '11px 18px', borderTop: '1px solid var(--color-border-secondary)', background: 'var(--color-background-secondary)', fontWeight: 700, alignItems: 'center', fontSize: 'var(--fs-sm)' }}>
              <span /><span />
              <span>TVA nette à verser (CA3)</span>
              <span /><span />
              <span className="mono" style={{ textAlign: 'right', fontSize: 'var(--fs-sm)', color: netDue >= 0 ? 'var(--pos)' : 'var(--neg)' }}>{netDue >= 0 ? '+' : ''}{fmt(netDue)}</span>
              <span />
            </div>
          </div>
        ) : (
          <div style={{ background: 'var(--status-partial-tint)', border: '0.5px solid #F0C070', borderRadius: 'var(--border-radius-lg)', padding: '14px 18px', marginBottom: 20, display: 'flex', alignItems: 'center', gap: 12, fontSize: 'var(--fs-sm)' }}>
            <Icon name="info-circle" size={18} />
            <div>
              <span style={{ fontWeight: 700, color: 'var(--status-partial)' }}>Régime {meta.label} — TVA non applicable.</span>
              {' '}Seuls les contribuables RNI (CA ≥ 50 M F CFA) sont habilités à facturer la TVA. Votre régime en est dispensé.
            </div>
          </div>
        )}

        {/* IS estimate */}
        <div style={{ background: 'var(--color-background-primary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)', boxShadow: 'var(--shadow-sm)', overflow: 'hidden', marginBottom: 20 }}>
          <div style={{ padding: '13px 18px', borderBottom: '0.5px solid var(--color-border-tertiary)', fontWeight: 700, fontSize: 'var(--fs-sm)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="building-bank" size={15} />IS / IBICA — Estimation période (27,5%)
          </div>
          {[
            { label: 'Produits (comptes 7xx)', value: periodRevenue,  sign: '+', color: 'var(--pos)' },
            { label: 'Charges (comptes 6xx)',  value: periodExpenses, sign: '−', color: 'var(--neg)' },
            { label: 'Résultat fiscal estimé', value: taxableProfit,  sign: taxableProfit >= 0 ? '+' : '−', color: taxableProfit >= 0 ? 'var(--pos)' : 'var(--neg)', bold: true },
          ].map((row, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 18px', borderTop: '0.5px solid var(--color-border-tertiary)', fontSize: 'var(--fs-sm)', fontWeight: row.bold ? 700 : 400 }}>
              <span style={{ flex: 1 }}>{row.label}</span>
              <span className="mono" style={{ color: row.color, fontWeight: row.bold ? 700 : 600 }}>
                {row.sign}{fmt(Math.abs(row.value))} F
              </span>
            </div>
          ))}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 18px', borderTop: '1px solid var(--color-border-secondary)', background: 'var(--color-background-secondary)', fontSize: 'var(--fs-sm)', fontWeight: 700 }}>
            <span style={{ flex: 1 }}>IS dû (taux 27,5% · minimum forfaitaire {regime === 'RNI' ? '1 000 000' : '300 000'} F)</span>
            <span className="mono" style={{ color: 'var(--brand)', fontSize: 'var(--fs-sm)' }}>{fmt(isEstimate)} F</span>
          </div>
          {retServices > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 18px', borderTop: '0.5px solid var(--color-border-tertiary)', fontSize: 'var(--fs-sm)' }}>
              <span style={{ flex: 1 }}>4091 — Retenues services subies (20–25%)</span>
              <span className="mono" style={{ color: 'var(--status-partial)', fontWeight: 700 }}>−{fmt(retServices)} F</span>
              <span style={{ fontSize: 'var(--fs-2xs)', fontWeight: 700, padding: '2px 8px', borderRadius: 20, background: 'var(--status-partial-tint)', color: 'var(--status-partial)' }}>Imputable IS</span>
            </div>
          )}
          <div style={{ padding: '9px 18px', background: firstYear ? 'var(--status-paid-tint)' : 'var(--color-background-secondary)', borderTop: '0.5px solid var(--color-border-tertiary)', fontSize: 'var(--fs-2xs)', color: firstYear ? 'var(--status-paid)' : 'var(--color-text-tertiary)', fontWeight: firstYear ? 600 : 400 }}>
            {firstYear
              ? '1ère année d\'exploitation — exonération du minimum forfaitaire IS applicable (Art.88-90 CGI).'
              : 'Estimation sur la base des écritures comptabilisées. Le résultat fiscal définitif inclut les réintégrations et déductions extra-comptables.'}
          </div>
        </div>

    </Page>
  );
}
