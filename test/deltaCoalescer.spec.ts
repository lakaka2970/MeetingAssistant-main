/**
 * P1-6: DeltaCoalescer merges desktop tokens but never lets a terminal event
 * overtake buffered text, and drops cancelled buffers cleanly.
 */
import { describe, expect, it } from 'vitest';
import { DeltaCoalescer } from '../electron/llm/deltaCoalescer';
import type { LlmEvent } from '../shared/protocol';

function harness(windowMs = 40, maxChars = 24) {
  const sent: LlmEvent[] = [];
  const timers = new Map<number, () => void>();
  let seq = 1;
  const c = new DeltaCoalescer((ev) => sent.push(ev), {
    windowMs,
    maxChars,
    setTimer: (fn) => {
      const id = seq++;
      timers.set(id, fn);
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (t) => {
      timers.delete(t as unknown as number);
    },
  });
  const runTimers = () => {
    const fns = [...timers.values()];
    timers.clear();
    for (const f of fns) f();
  };
  return { c, sent, runTimers };
}

describe('DeltaCoalescer', () => {
  it('merges sub-threshold deltas and flushes on timer', () => {
    const { c, sent, runTimers } = harness();
    c.push({ requestId: 'r1', kind: 'delta', text: '你好' });
    c.push({ requestId: 'r1', kind: 'delta', text: '世界' });
    expect(sent).toEqual([]);
    runTimers();
    expect(sent).toEqual([{ requestId: 'r1', kind: 'delta', text: '你好世界' }]);
  });

  it('flushes immediately at the character threshold', () => {
    const { c, sent } = harness(40, 10);
    c.push({ requestId: 'r1', kind: 'delta', text: '123456' });
    expect(sent).toHaveLength(0);
    c.push({ requestId: 'r1', kind: 'delta', text: '78901' });
    expect(sent).toEqual([{ requestId: 'r1', kind: 'delta', text: '12345678901' }]);
  });

  it('flushes this requestId reasoning+delta before done, without disturbing other requests', () => {
    const { c, sent } = harness();
    c.push({ requestId: 'other', kind: 'delta', text: 'other text' });
    c.push({ requestId: 'r1', kind: 'reasoning', text: 'think' });
    c.push({ requestId: 'r1', kind: 'delta', text: 'ans' });
    c.push({ requestId: 'r1', kind: 'done', text: 'ans' });
    expect(sent).toEqual([
      { requestId: 'r1', kind: 'reasoning', text: 'think' },
      { requestId: 'r1', kind: 'delta', text: 'ans' },
      { requestId: 'r1', kind: 'done', text: 'ans' },
    ]);
  });

  it('discardRequest drops buffered tokens for a cancelled request', () => {
    const { c, sent, runTimers } = harness();
    c.push({ requestId: 'r1', kind: 'delta', text: 'stale' });
    c.discardRequest('r1');
    runTimers();
    expect(sent).toEqual([]);
  });
});
