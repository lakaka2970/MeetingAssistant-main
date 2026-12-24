/**
 * Pure session/turn reducers shared by App.tsx and unit tests.
 * Keeping them free of React lets us verify the two invariants that matter for
 * latency and correctness:
 *   1. a late event for one request never touches other sessions' or turns'
 *      array/object identities (so React.memo siblings never re-render);
 *   2. cancelled or partial (truncated / stalled) answers never enter the
 *      next-turn conversation history.
 */

import type { WebSourceView } from './protocol';

export interface TurnLike {
  id: string;
  kind: string;
  label: string;
  text: string;
  status: 'streaming' | 'done' | 'error' | 'cancelled';
  partial?: boolean;
  reasoning?: string;
  web?: WebSourceView[];
  webPending?: boolean;
  webSup?: string;
}

export interface SessionTurnsLike<T extends TurnLike> {
  turns: T[];
}

/**
 * Map `updater` over the turn with `requestId` ONLY when a non-cancelled match
 * exists. Returns the original array reference when nothing matched or the
 * target turn is already cancelled (late delta/done after user cancel).
 */
export function updateTurnInSessions<S extends SessionTurnsLike<T>, T extends TurnLike>(
  list: S[],
  requestId: string,
  updater: (t: T) => T,
): S[] {
  let targetSession = -1;
  let targetTurn: T | undefined;
  for (let i = 0; i < list.length; i++) {
    const hit = list[i].turns.find((t) => t.id === requestId);
    if (hit) {
      targetSession = i;
      targetTurn = hit;
      break;
    }
  }
  if (targetSession < 0 || !targetTurn || targetTurn.status === 'cancelled') return list;
  const nextTurn = updater(targetTurn);
  if (nextTurn === targetTurn) return list;
  const s = list[targetSession];
  return list.map((cur, i) =>
    i !== targetSession ? cur : { ...cur, turns: s.turns.map((t) => (t.id === requestId ? nextTurn : t)) },
  );
}

/** History fed to the next LLM call: clean, complete, non-translate answers. */
export function buildTurnHistory(
  turns: readonly TurnLike[],
  maxTurns = 8,
): { role: 'user' | 'assistant'; content: string }[] {
  return turns
    .filter((t) => t.status === 'done' && !t.partial && t.kind !== 'translate')
    .slice(-maxTurns)
    .flatMap((t) => [
      { role: 'user' as const, content: t.label },
      { role: 'assistant' as const, content: t.text },
    ]);
}

/**
 * While any turn streams, tokens arrive continuously and would reset a trailing
 * debounce forever; save on a fixed interval instead, then debounce normally.
 */
export const PERSIST_STREAM_INTERVAL_MS = 2_800;
export const PERSIST_IDLE_DEBOUNCE_MS = 300;

/** Fallback label repair when a turn's text does not map cleanly to one bubble. */
export function afterFallbackLabel(currentLabel: string, before: string, after: string): string {
  if (!currentLabel) return '';
  if (before && currentLabel.includes(before)) return currentLabel.replace(before, after);
  return after.trim() || currentLabel;
}
