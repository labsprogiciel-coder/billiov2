// A figure against the one before: the change in %, and the pill that says it.

/** Change from `previous` to `current` in whole %; null when there was nothing before. */
export function deltaPct(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  // `|| 0` turns a −0 into 0, so a tiny drop reads « stable »
  return Math.round(((current - previous) / previous) * 100) || 0;
}

export type DeltaTone = 'good' | 'late' | undefined;

export interface DeltaPill { text: string; tone: DeltaTone }

/**
 * The pill for a change: « +12 % », « −8 % » (true minus sign) or « stable »,
 * green when it goes the right way and red when it goes the wrong way.
 * `higherIsBetter` is false for figures like a delay or an amount still due.
 */
export function deltaPill(pct: number, higherIsBetter = true): DeltaPill {
  if (pct === 0) return { text: 'stable', tone: undefined };
  const up = pct > 0;
  return {
    text: `${up ? '+' : '\u2212'}${Math.abs(pct)}\u00a0%`,
    tone: up === higherIsBetter ? 'good' : 'late',
  };
}
