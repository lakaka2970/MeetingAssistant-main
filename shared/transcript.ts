/**
 * Transcript assembly: pure logic, unit-tested.
 * Lesson from Natively: STT can split one sentence into fragments — merge
 * same-speaker segments that arrive close together, capped in length.
 */
import type { SegmentCloseReason } from './protocol';

export interface TranscriptSegment {
  id: number;
  text: string;
  lang?: string;
  /** 'them' (system audio) | 'me' (microphone); default 'them' */
  speaker?: 'them' | 'me';
  /** inline Chinese translation (off-session, user-triggered) */
  translation?: string;
  translating?: boolean;
  /** Date.now() of speech start/end (from ASR timings) */
  startTs: number;
  endTs: number;
  /**
   * Why the VAD closed this line. Speculative answering needs it: a line ended
   * by silence may keep growing, one ended by maxlen is finished, and a flush
   * must not start a paid request at all. Optional because sessions written
   * before it existed, and services that finalise on their own, have none.
   */
  reason?: SegmentCloseReason;
  /** end-to-end latency (speech end -> rendered), for the HUD */
  e2eMs?: number;
  inferMs?: number;
  /**
   * P2: the bubble text before an async LLM revision rewrote it. Present only
   * when a revision was applied, so the UI can mark it and offer a one-click
   * restore (see revertSegmentRevision).
   */
  rawText?: string;
}

export interface AppendOptions {
  mergeWindowMs: number;
  maxMergedChars: number;
  maxSegments: number;
}

export const DEFAULT_APPEND_OPTIONS: AppendOptions = {
  mergeWindowMs: 2500,
  maxMergedChars: 600,
  maxSegments: 500,
};

const CJK_RE = /[぀-ヿ㐀-鿿豈-﫿]/;

/** Join two texts; no space between CJK boundaries, single space otherwise. */
export function joinTexts(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  const lc = left[left.length - 1];
  const rc = right[0];
  if (CJK_RE.test(lc) || CJK_RE.test(rc)) return left + right;
  return `${left} ${right}`;
}

/**
 * Append a segment, merging into the previous one when it arrives within
 * mergeWindowMs of the previous end and the merged text stays short enough.
 * Returns a NEW array (react-friendly); drops oldest beyond maxSegments.
 */
export function appendSegment(
  list: readonly TranscriptSegment[],
  seg: TranscriptSegment,
  opts: AppendOptions = DEFAULT_APPEND_OPTIONS,
): TranscriptSegment[] {
  const text = seg.text.trim();
  if (!text) return [...list];

  const last = list[list.length - 1];
  // only merge fragments from the SAME speaker (dual-channel: 对方 vs 我);
  // never into a bubble that is translated/translating (译文会与合并后原文错位)
  if (
    last &&
    (last.speaker ?? 'them') === (seg.speaker ?? 'them') &&
    !last.translation &&
    !last.translating
  ) {
    const gap = seg.startTs - last.endTs;
    const merged = joinTexts(last.text, text);
    // small negative gaps happen when pre-roll audio overlaps the previous tail
    if (gap >= -750 && gap <= opts.mergeWindowMs && merged.length <= opts.maxMergedChars) {
      const next = list.slice(0, -1);
      next.push({
        ...last,
        text: merged,
        endTs: seg.endTs,
        lang: seg.lang ?? last.lang,
        e2eMs: seg.e2eMs,
        inferMs: seg.inferMs,
      });
      return next;
    }
  }

  const next = [...list, { ...seg, text }];
  if (next.length > opts.maxSegments) next.splice(0, next.length - opts.maxSegments);
  return next;
}

/**
 * Next UI-unique segment id for a session's list. The worker's own segment
 * counter resets on every engine rebuild, so its ids DUPLICATE across the
 * lifetime of a persisted session — translations keyed by id then land on
 * every bubble sharing it (and React keys collide). Always derive the id
 * from what the session already holds.
 */
export function nextSegmentId(list: readonly TranscriptSegment[]): number {
  let max = 0;
  for (const s of list) if (s.id > max) max = s.id;
  return max + 1;
}

/** re-id a legacy list sequentially (heals persisted duplicate ids). */
export function reindexSegments(list: readonly TranscriptSegment[]): TranscriptSegment[] {
  return list.map((s, i) => ({ ...s, id: i + 1 }));
}

/** p50/p95 helper for the latency HUD. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((x, y) => x - y);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

// ---------- P2: async LLM segment revisions ----------

/**
 * Where one worker segment landed in the UI list. The renderer records this on
 * append because `appendSegment` may merge the new text into the previous
 * bubble, and the renderer re-ids every bubble — so the worker's own id cannot
 * find the bubble by itself.
 */
export interface SegmentOrigin {
  bubbleId: number;
  /** the trimmed text this segment contributed (for locating the tail in a merge) */
  contributedText: string;
}

export interface SegmentRevision {
  /** the worker's segment id (AsrSegmentEvent.id) */
  id: number;
  before: string;
  after: string;
}

/**
 * Record the bubble a worker segment landed in after `appendSegment`. The last
 * bubble is correct in both cases: a merge keeps the previous bubble's id, an
 * append creates a new last bubble whose id is the same one.
 */
export function recordSegmentOrigin(
  origins: Map<number, SegmentOrigin>,
  workerSegId: number,
  list: readonly TranscriptSegment[],
  contributedText: string,
): void {
  const last = list[list.length - 1];
  if (!last) return;
  origins.set(workerSegId, { bubbleId: last.id, contributedText: contributedText.trim() });
}

/**
 * Apply a `segment-revised` event: replace the first occurrence of `before` in
 * the mapped bubble with `after`, and keep the original text in `rawText`.
 * Returns null when the bubble or the text cannot be located — the caller
 * silently skips in that case (a merged or edited bubble may no longer contain
 * the exact `before`).
 */
export function applySegmentRevision(
  list: readonly TranscriptSegment[],
  origins: ReadonlyMap<number, SegmentOrigin>,
  rev: SegmentRevision,
): TranscriptSegment[] | null {
  const origin = origins.get(rev.id);
  if (!origin || !rev.before) return null;
  const idx = list.findIndex((s) => s.id === origin.bubbleId);
  if (idx < 0) return null;
  const seg = list[idx];
  const at = seg.text.indexOf(rev.before);
  if (at < 0) return null;
  const next = list.slice();
  next[idx] = {
    ...seg,
    text: seg.text.slice(0, at) + rev.after + seg.text.slice(at + rev.before.length),
    rawText: seg.rawText ?? seg.text,
  };
  return next;
}

/**
 * One-click restore: put the pre-revision text back and forget `rawText`.
 * Returns null when the bubble has nothing to revert.
 */
export function revertSegmentRevision(
  list: readonly TranscriptSegment[],
  bubbleId: number,
): TranscriptSegment[] | null {
  const idx = list.findIndex((s) => s.id === bubbleId);
  if (idx < 0) return null;
  const seg = list[idx];
  if (seg.rawText === undefined || seg.rawText === null) return null;
  const next = list.slice();
  const restored: TranscriptSegment = { ...seg, text: seg.rawText };
  delete restored.rawText;
  next[idx] = restored;
  return next;
}
