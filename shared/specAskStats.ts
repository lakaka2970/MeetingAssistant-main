/**
 * Running counts for speculative answering (P0-1), kept because the switch is
 * only defensible with numbers: the guide's acceptance gate is "run 3 real
 * meetings, then decide whether the extra (billed) retracted calls are worth
 * the ~1.1 s saved". Fired / replaced is that number.
 *
 * Lives in shared/ so the renderer (which is where the plan is applied) can
 * increment it and main can read it for the diagnostics report. Aggregate only:
 * no question text, no ids, no timestamps.
 */

export type SpecAskAction = 'fire' | 'replace' | 'debounce' | 'skip';

export interface SpecAskStats {
  fired: number;
  replaced: number;
  debounced: number;
  skipped: number;
  /** replaced / (fired + replaced); 0 until something speculative happened */
  retractRate: number;
}

const counts: Record<SpecAskAction, number> = {
  fire: 0,
  replace: 0,
  debounce: 0,
  skip: 0,
};

/** Count one applied plan. Unknown actions are ignored: the call sites are
 * plain strings, and a typo must not throw in the middle of a meeting. */
export function recordSpecAskEvent(action: SpecAskAction): void {
  if (action in counts) counts[action] += 1;
}

export function specAskStats(): SpecAskStats {
  // a 'replace' is also a speculative send that was thrown away, so it belongs
  // in the denominator: the question is "how often was a guess wrong"
  const guesses = counts.fire + counts.replace;
  return {
    fired: counts.fire,
    replaced: counts.replace,
    debounced: counts.debounce,
    skipped: counts.skip,
    retractRate: guesses ? counts.replace / guesses : 0,
  };
}

export function resetSpecAskStats(): void {
  for (const k of Object.keys(counts) as SpecAskAction[]) counts[k] = 0;
}
