import { describe, expect, it } from 'vitest';
import { deltaPct, deltaPill } from '@/lib/compare';

describe('deltaPct', () => {
  it('is the change in whole %', () => {
    expect(deltaPct(112, 100)).toBe(12);
    expect(deltaPct(92, 100)).toBe(-8);
    expect(deltaPct(100, 100)).toBe(0);
    expect(deltaPct(99.9, 100)).toBe(0);
    expect(Object.is(deltaPct(99.9, 100), 0)).toBe(true);
  });
  it('is null without anything before', () => {
    expect(deltaPct(50, 0)).toBeNull();
    expect(deltaPct(50, -10)).toBeNull();
  });
});

describe('deltaPill', () => {
  it('signs the change with a true minus sign', () => {
    expect(deltaPill(12).text).toBe('+12 %');
    expect(deltaPill(-8).text).toBe('−8 %');
    expect(deltaPill(0)).toEqual({ text: 'stable', tone: undefined });
  });
  it('is green when it goes the right way', () => {
    expect(deltaPill(12).tone).toBe('good');
    expect(deltaPill(-8).tone).toBe('late');
    // a delay or an amount due: lower is better
    expect(deltaPill(12, false).tone).toBe('late');
    expect(deltaPill(-8, false).tone).toBe('good');
  });
});
