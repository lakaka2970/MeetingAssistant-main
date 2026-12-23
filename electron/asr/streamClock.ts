/**
 * Service audio time -> the wallclock at which we actually captured that sample.
 *
 * `epoch + endMs` assumed the service's audio clock advances exactly with wall
 * time from session open. It does not: the pre-roll is pushed in one burst, and
 * every frame after that is delivered whenever the tap produced it. The error is
 * a per-session offset on the whole e2e number — exactly the kind of thing that
 * makes a fixed 1.7 s look like model latency when it is arithmetic.
 *
 * One clock per session, not per channel: closing a session and opening the next
 * one (which the VAD-triggered finalize now does on every utterance) leaves the
 * old session's final sentence in flight, and if it had to read the new
 * session's anchors the lookup silently returned a time ~10 s away.
 *
 * P0-2: a PERSISTENT session can stay open for hours. Anchors used to be kept for
 * the whole session; they are now kept for a bounded window — a reply refers to
 * audio at most seconds old, so older anchors are only memory (and a scan cost
 * that grows with session length).
 *
 * Pure: no fs, no electron, no network — unit-tested directly.
 */

export interface StreamAnchor {
  /** cumulative audio time at the END of this frame, in ms */
  audioMs: number;
  /** Date.now() at capture of that frame's last sample */
  captureTs: number;
}

export interface StreamClock {
  anchors: StreamAnchor[];
  /** total audio pushed so far, in ms */
  pushedMs: number;
}

/** how much anchor history a session keeps (well above any reply's lag) */
export const CLOCK_ANCHOR_WINDOW_MS = 60_000;

export function recordPushedAudio(clock: StreamClock, ms: number, captureTs: number): void {
  clock.pushedMs += ms;
  clock.anchors.push({ audioMs: clock.pushedMs, captureTs });
  // keep at least one anchor even if a single push is longer than the window
  const cutoff = clock.pushedMs - CLOCK_ANCHOR_WINDOW_MS;
  let drop = 0;
  while (drop + 1 < clock.anchors.length && clock.anchors[drop].audioMs < cutoff) drop++;
  if (drop > 0) clock.anchors.splice(0, drop);
}

/** wallclock of the frame containing service time `ms`, or the epoch fallback */
export function captureWallAt(clock: StreamClock, epoch: number, ms: number): number {
  for (const anchor of clock.anchors) {
    if (anchor.audioMs >= ms) return anchor.captureTs;
  }
  return epoch + ms;
}
