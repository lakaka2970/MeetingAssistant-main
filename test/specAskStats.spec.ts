/**
 * P0-1 acceptance needs numbers, not impressions. The guide's gate is "3 real
 * meetings, then decide whether the duplicate-billing increase is acceptable" —
 * which is impossible without counting fired / replaced / discarded asks.
 *
 * Kept pure and aggregate-only: nothing here identifies a question or a person,
 * so the counters may ride in the diagnostics report.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { resetSpecAskStats, specAskStats, recordSpecAskEvent } from '../shared/specAskStats';

beforeEach(() => resetSpecAskStats());

describe('speculative-ask counters', () => {
  it('starts empty', () => {
    expect(specAskStats()).toEqual({ fired: 0, replaced: 0, debounced: 0, skipped: 0, retractRate: 0 });
  });

  it('counts each plan action', () => {
    recordSpecAskEvent('fire');
    recordSpecAskEvent('fire');
    recordSpecAskEvent('replace');
    recordSpecAskEvent('debounce');
    recordSpecAskEvent('skip');
    const s = specAskStats();
    expect(s).toMatchObject({ fired: 2, replaced: 1, debounced: 1, skipped: 1 });
  });

  it('reports the retraction rate against speculative asks, not all asks', () => {
    // 6 first-guesses + 2 retractions = 8 speculative sends, 2 thrown away.
    // The debounced line is in the tally but NOT in the denominator: the
    // question is "how often was a guess wrong", and a debounce is not a guess.
    for (let i = 0; i < 6; i++) recordSpecAskEvent('fire');
    recordSpecAskEvent('replace');
    recordSpecAskEvent('replace');
    recordSpecAskEvent('debounce');
    expect(specAskStats().retractRate).toBeCloseTo(0.25, 5);
  });

  it('is 0 rather than NaN before anything speculative happened', () => {
    recordSpecAskEvent('debounce');
    expect(specAskStats().retractRate).toBe(0);
  });

  it('ignores an unknown action', () => {
    // the counter is fed from JS call sites; a typo must not throw mid-meeting
    recordSpecAskEvent('nonsense' as never);
    expect(specAskStats().fired).toBe(0);
  });
});
