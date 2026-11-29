// The organisation's stock levels (PRO-247), read once per page and again on demand.

import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/context/AppContext';
import { fetchStockLevels } from '@/lib/api/stock';
import type { StockLevels } from '@/lib/stock';

export interface StockLevelsState {
  /** null while loading or after an error */
  levels: StockLevels | null;
  failed: boolean;
  reload: () => void;
}

/** `enabled` false reads nothing (a page without any tracked product). */
export function useStockLevels(enabled = true): StockLevelsState {
  const { orgId } = useApp();
  const [levels, setLevels] = useState<StockLevels | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled || !orgId) return;
    let live = true;
    fetchStockLevels(orgId)
      .then(l => { if (live) { setLevels(l); setFailed(false); } })
      .catch(err => { console.error('[fetchStockLevels]', err); if (live) setFailed(true); });
    return () => { live = false; };
  }, [enabled, orgId, tick]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  return { levels, failed, reload };
}
