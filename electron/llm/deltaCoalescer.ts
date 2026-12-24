/**
 * Desktop delta coalescer (P1-6): collapses token-by-token `delta` / `reasoning`
 * events into 40 ms (or >=24 char) IPC sends so React is not re-rendered once
 * per SSE chunk. Any non-buffered event (done/error/web/web-sup/web-done/
 * web-pending) first flushes that requestId's pending text so wire order is
 * strictly preserved — a terminal `done` never overtakes its last tokens.
 *
 * Pure logic — send and timers are injected, no electron imports.
 */
import type { LlmEvent } from '../../shared/protocol';

type StreamKind = 'delta' | 'reasoning';

interface Bucket {
  requestId: string;
  kind: StreamKind;
  parts: string[];
  chars: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface DeltaCoalescerOpts {
  windowMs?: number;
  maxChars?: number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void;
}

export class DeltaCoalescer {
  private buckets = new Map<string, Bucket>();
  private readonly windowMs: number;
  private readonly maxChars: number;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (t: ReturnType<typeof setTimeout>) => void;

  constructor(
    private readonly send: (ev: LlmEvent) => void,
    opts: DeltaCoalescerOpts = {},
  ) {
    this.windowMs = opts.windowMs ?? 40;
    this.maxChars = opts.maxChars ?? 24;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t));
  }

  push(ev: LlmEvent): void {
    if (ev.kind !== 'delta' && ev.kind !== 'reasoning') {
      this.flushRequest(ev.requestId);
      this.send(ev);
      return;
    }
    const kind: StreamKind = ev.kind;
    const key = `${ev.requestId}${String.fromCharCode(0)}${kind}`;
    let b = this.buckets.get(key);
    if (!b) {
      b = { requestId: ev.requestId, kind, parts: [], chars: 0, timer: null };
      this.buckets.set(key, b);
    }
    b.parts.push(ev.text);
    b.chars += ev.text.length;
    if (b.chars >= this.maxChars) {
      this.flushBucket(key, b);
      return;
    }
    if (b.timer === null) {
      b.timer = this.setTimer(() => {
        const cur = this.buckets.get(key);
        if (cur) this.flushBucket(key, cur);
      }, this.windowMs);
      b.timer.unref?.();
    }
  }

  private flushBucket(key: string, b: Bucket): void {
    if (b.timer !== null) {
      this.clearTimer(b.timer);
      b.timer = null;
    }
    this.buckets.delete(key);
    if (!b.parts.length) return;
    const text = b.parts.join('');
    this.send({ requestId: b.requestId, kind: b.kind, text });
  }

  /** Flush pending text for one request without emitting any terminal event. */
  flushRequest(requestId: string): void {
    for (const kind of ['reasoning', 'delta'] as const) {
      const key = `${requestId}${String.fromCharCode(0)}${kind}`;
      const b = this.buckets.get(key);
      if (b) this.flushBucket(key, b);
    }
  }

  /** Drop buffered chunks for a cancelled request without emitting them. */
  discardRequest(requestId: string): void {
    for (const kind of ['reasoning', 'delta'] as const) {
      const key = `${requestId}${String.fromCharCode(0)}${kind}`;
      const b = this.buckets.get(key);
      if (!b) continue;
      if (b.timer !== null) this.clearTimer(b.timer);
      this.buckets.delete(key);
    }
  }

  flushAll(): void {
    for (const [key, b] of [...this.buckets]) this.flushBucket(key, b);
  }
}
