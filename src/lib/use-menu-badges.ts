// The top bar's « what waits » pills and menu hints (src/lib/menu-badges.ts),
// fed by light reads: a count of draft entries, the Coffre's documents (as the
// Coffre page reads them), last year's and this year's fiscal periods for the
// month to close, and the organisation's « Marquer déclarée » marks (table
// tax_declarations) for the fiscal calendar worked out here from the regime. Read on
// mount and again on a route change (at most every REFRESH_MS), or at once when a page
// says something moved (MENU_REFRESH_EVENT, TAX_DECLARED_EVENT). A read that fails
// only hides its part.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { useModules } from '@/lib/use-modules';
import { countDraftEntries, fetchFiscalPeriods } from '@/lib/api/accounting';
import { fetchDocuments } from '@/lib/api/documents';
import { fieldsToCheck, isUnlinked } from '@/lib/vault';
import { todayISO, invoiceBalance } from '@/lib/invoice-status';
import { quoteUrgency } from '@/lib/sales-tables';
import { orgRegimeToMeta, taxCalendar, type DeclaredMarks } from '@/lib/tax-calendar';
import { loadDeclared, TAX_DECLARED_EVENT } from '@/lib/tax-declarations';
import { accountingBadges, monthToClose, salesBadges, type MenuBadges } from '@/lib/menu-badges';

/** A page changed what waits (an entry posted, a document checked): read the counts again. */
export const MENU_REFRESH_EVENT = 'billio:menu-refresh';
export function refreshMenuBadges(): void {
  try { window.dispatchEvent(new Event(MENU_REFRESH_EVENT)); } catch { /* no window */ }
}

const REFRESH_MS = 15_000;

interface Fetched {
  drafts: number | null;
  vault: { toCheck: number; unlinked: number } | null;
  monthToClose: number | null;
  /** The marks of « Marquer déclarée »; null: not read (the tax part is hidden). */
  declared: DeclaredMarks | null;
  /** The organisation these were read for (an organisation switch shows no marks until its own land). */
  orgId: string | null;
}
const NOTHING: Fetched = { drafts: null, vault: null, monthToClose: null, declared: null, orgId: null };

const settled = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null);

export function useMenuBadges(): MenuBadges {
  const { orgId, invoices, payments, quotes, hasFeature, orgSettings, loading } = useApp();
  const { postable } = usePermissions();
  const { accounting } = useModules();
  const { pathname } = useLocation();
  const today = todayISO();

  const ledger = hasFeature('accounting_syscohada');
  const closing = hasFeature('period_closing');
  const on = !loading && !!orgId && accounting && postable;

  const [fetched, setFetched] = useState<Fetched>(NOTHING);
  const [tick, setTick] = useState(0);
  const last = useRef(0);
  const lastKey = useRef('');
  // The latest read wins; a read skipped by the throttle leaves the one in flight to land
  const request = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    const force = () => { last.current = 0; setTick(t => t + 1); };
    window.addEventListener(MENU_REFRESH_EVENT, force);
    window.addEventListener(TAX_DECLARED_EVENT, force);
    return () => { window.removeEventListener(MENU_REFRESH_EVENT, force); window.removeEventListener(TAX_DECLARED_EVENT, force); };
  }, []);

  useEffect(() => {
    if (!on) { request.current++; lastKey.current = ''; setFetched(NOTHING); return; }
    const key = `${orgId}:${ledger}:${closing}`;
    if (key === lastKey.current && Date.now() - last.current < REFRESH_MS) return;
    lastKey.current = key;
    last.current = Date.now();
    const id = ++request.current;
    const y = Number(today.slice(0, 4));
    const prevYear = Number(today.slice(5, 7)) === 1 ? y - 1 : y;
    void Promise.allSettled([
      ledger ? countDraftEntries(orgId) : Promise.reject(new Error('off')),
      ledger ? fetchDocuments(orgId) : Promise.reject(new Error('off')),
      closing ? fetchFiscalPeriods(orgId, prevYear) : Promise.reject(new Error('off')),
      // `on` means a role that posts: it may move this browser's old marks to the table
      ledger ? loadDeclared(orgId, { canPost: true }) : Promise.reject(new Error('off')),
    ]).then(([d, docs, periods, marks]) => {
      if (!alive.current || id !== request.current) return;
      const list = settled(docs);
      const vault = list?.filter(doc => doc.source === 'vault');
      const p = settled(periods);
      setFetched({
        drafts: settled(d),
        vault: vault ? {
          toCheck: vault.filter(doc => doc.readStatus === 'to_check' && fieldsToCheck(doc).length > 0).length,
          unlinked: vault.filter(isUnlinked).length,
        } : null,
        monthToClose: p ? monthToClose(p, today) : null,
        declared: settled(marks),
        orgId,
      });
    });
    // pathname: read again on a route change (throttled above)
  }, [on, orgId, ledger, closing, pathname, tick, today]);

  const taxRegime = orgSettings.taxRegime;
  // Another organisation's marks would count the wrong deadlines as declared: wait for this one's
  const declared = fetched.orgId === orgId ? fetched.declared : null;
  const deadlines = useMemo(() => {
    // Without the marks, every deadline would read as not declared: the tax part waits for them
    if (!on || !ledger || !declared) return null;
    const { regime, meta } = orgRegimeToMeta(taxRegime);
    const rules = { regime, canInvoiceTVA: meta.canInvoiceTVA, declarations: meta.declarations };
    return taxCalendar({ year: Number(today.slice(0, 4)), today, current: rules, previous: rules, declared });
  }, [on, ledger, taxRegime, today, declared]);

  const sales = useMemo(() => {
    const late = invoices.filter(i => i.status === 'overdue');
    return salesBadges({
      overdue: { count: late.length, amount: late.reduce((s, i) => s + invoiceBalance(i, payments).balance, 0) },
      quotesWaiting: quotes.filter(q => quoteUrgency(q, today) === 'waiting').length,
    });
  }, [invoices, payments, quotes, today]);

  return useMemo(() => {
    const acc = on ? accountingBadges({ ...fetched, deadlines, today }) : { badge: null, hints: {} };
    return { accounting: acc.badge, sales: sales.badge, hints: { ...sales.hints, ...acc.hints } };
  }, [on, fetched, deadlines, today, sales]);
}
