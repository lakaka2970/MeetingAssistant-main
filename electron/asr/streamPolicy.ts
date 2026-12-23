/**
 * P0-2: when the local VAD ends an utterance, should the streaming session be
 * closed (the default, and the source of the 872–882 ms local e2e) or kept open
 * so the service endpoints sentences (the opt-in A/B)?
 *
 * Pure so the decision is unit-testable without a worker or a socket.
 */
import type { AsrStreamMode } from '../../shared/protocol';

/** true = finalize the WS session now (the `per-utterance` behaviour) */
export function closesSessionOnVadSegment(mode: AsrStreamMode | undefined): boolean {
  return mode !== 'persistent';
}
