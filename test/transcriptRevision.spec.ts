/**
 * P2: applying an async LLM revision to the transcript bubble.
 *
 * The hazard the guide names: `appendSegment` merges short same-speaker
 * segments into one bubble and the renderer re-ids them, so a worker segment id
 * cannot find the bubble by itself. The renderer therefore records, when it
 * appends, which bubble each worker segment landed in — including the merge
 * case. On a revision it replaces the first occurrence of `before` in that
 * bubble, and silently skips anything it cannot locate.
 */
import { describe, expect, it } from 'vitest';
import {
  appendSegment,
  applySegmentRevision,
  recordSegmentOrigin,
  revertSegmentRevision,
  type SegmentOrigin,
  type TranscriptSegment,
} from '../shared/transcript';

function seg(id: number, text: string, startTs: number, endTs: number): TranscriptSegment {
  return { id, text, startTs, endTs };
}

describe('applySegmentRevision', () => {
  it('replaces the first occurrence in the bubble and keeps the original as rawText', () => {
    let list = appendSegment([], seg(1, '我们用非极大值移植', 0, 1000));
    const origins = new Map<number, SegmentOrigin>();
    recordSegmentOrigin(origins, 7, list, '我们用非极大值移植');
    const revised = applySegmentRevision(list, origins, {
      id: 7,
      before: '非极大值移植',
      after: '非极大值抑制',
    });
    expect(revised).not.toBeNull();
    expect(revised![0].text).toBe('我们用非极大值抑制');
    expect(revised![0].rawText).toBe('我们用非极大值移植');
    // the input list is not mutated
    expect(list[0].text).toBe('我们用非极大值移植');
  });

  it('finds the right bubble when the segment merged into an earlier one', () => {
    let list = appendSegment([], seg(1, '第一个问题', 0, 1000));
    const origins = new Map<number, SegmentOrigin>();
    recordSegmentOrigin(origins, 1, list, '第一个问题');
    // gap 500 ms and short text → appendSegment merges into bubble 1
    list = appendSegment(list, seg(2, '非极大值移植', 1500, 2000));
    expect(list).toHaveLength(1);
    recordSegmentOrigin(origins, 2, list, '非极大值移植');

    const revised = applySegmentRevision(list, origins, {
      id: 2,
      before: '非极大值移植',
      after: '非极大值抑制',
    });
    expect(revised).not.toBeNull();
    expect(revised![0].text).toBe('第一个问题非极大值抑制');
    expect(revised![0].rawText).toBe('第一个问题非极大值移植');
  });

  it('silently skips when the id is unknown or the text is gone', () => {
    const list = appendSegment([], seg(1, '原句', 0, 1000));
    const origins = new Map<number, SegmentOrigin>();
    recordSegmentOrigin(origins, 1, list, '原句');
    expect(
      applySegmentRevision(list, origins, { id: 999, before: '原句', after: '改' }),
    ).toBeNull();
    expect(
      applySegmentRevision(list, origins, { id: 1, before: '不存在', after: '改' }),
    ).toBeNull();
    expect(list[0].text).toBe('原句');
  });

  it('keeps the ORIGINAL rawText across a second revision', () => {
    let list = appendSegment([], seg(1, 'aaa', 0, 1000));
    const origins = new Map<number, SegmentOrigin>();
    recordSegmentOrigin(origins, 1, list, 'aaa');
    const r1 = applySegmentRevision(list, origins, { id: 1, before: 'aaa', after: 'bbb' })!;
    const r2 = applySegmentRevision(r1, origins, { id: 1, before: 'bbb', after: 'ccc' })!;
    expect(r2[0].text).toBe('ccc');
    expect(r2[0].rawText).toBe('aaa');
  });

  it('does not touch a different bubble', () => {
    let list = appendSegment([], seg(1, '第一句', 0, 1000));
    list = appendSegment(list, seg(2, '第二句', 10_000, 11_000));
    expect(list).toHaveLength(2);
    const origins = new Map<number, SegmentOrigin>();
    recordSegmentOrigin(origins, 1, list.slice(0, 1), '第一句');
    recordSegmentOrigin(origins, 2, list, '第二句');
    const revised = applySegmentRevision(list, origins, { id: 2, before: '第二句', after: '改后' });
    expect(revised![0].text).toBe('第一句');
    expect(revised![1].text).toBe('改后');
  });
});

describe('revertSegmentRevision', () => {
  it('restores the raw text and clears rawText', () => {
    let list = appendSegment([], seg(1, '我们用非极大值移植', 0, 1000));
    const origins = new Map<number, SegmentOrigin>();
    recordSegmentOrigin(origins, 1, list, '我们用非极大值移植');
    list = applySegmentRevision(list, origins, {
      id: 1,
      before: '非极大值移植',
      after: '非极大值抑制',
    })!;
    expect(list[0].rawText).toBe('我们用非极大值移植');
    const reverted = revertSegmentRevision(list, 1);
    expect(reverted).not.toBeNull();
    expect(reverted![0].text).toBe('我们用非极大值移植');
    expect(reverted![0].rawText).toBeUndefined();
  });

  it('returns null when there is nothing to revert', () => {
    const list = appendSegment([], seg(1, '原句', 0, 1000));
    expect(revertSegmentRevision(list, 1)).toBeNull();
    expect(revertSegmentRevision(list, 42)).toBeNull();
  });
});
