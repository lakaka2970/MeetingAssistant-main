/**
 * VectorStore bounded top-K + unit-vector dot search must agree with the
 * brute-force cosine reference and leave serialized vectors untouched.
 */
import { describe, expect, it } from 'vitest';
import { VectorStore } from '../electron/rag/vector-store';
import type { RagHit, RagSearchOptions } from '../electron/rag/vector-store';

function refCosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

function bruteSearch(store: VectorStore, q: Float32Array, opts: RagSearchOptions): { id: number; score: number }[] {
  const topK = opts.topK ?? 5;
  const minScore = opts.minScore ?? 0.2;
  const out: { id: number; score: number }[] = [];
  for (const r of store.allRecords()) {
    if (opts.sources && !opts.sources.includes(r.source)) continue;
    if (opts.excludeSources && opts.excludeSources.includes(r.source)) continue;
    if (opts.sessionId === undefined) {
      if (r.sessionId !== undefined) continue;
    } else if (r.sessionId !== undefined && r.sessionId !== opts.sessionId) continue;
    out.push({ id: r.id, score: refCosine(q, (r as unknown as { __v: Float32Array }).__v) });
  }
  return out
    .filter((h) => h.score >= minScore)
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, topK);
}

describe('VectorStore.search bounded + unit-vector implementation', () => {
  it('matches brute-force ranking/filtering across options and preserves raw vectors in serialize()', () => {
    let seed = 1234567;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    const vectors: Record<number, Float32Array> = {};
    const store = new VectorStore('m');
    const sources = ['doc', 'qa', 'fact'] as const;
    for (let i = 0; i < 150; i++) {
      const v = new Float32Array(16);
      for (let j = 0; j < 16; j++) v[j] = rand();
      const source = sources[i % 3];
      const sessionId = i % 4 === 0 ? undefined : i % 2 === 0 ? 's1' : 's2';
      const rec = store.add({ source, sessionId, ref: `f${i % 7}`, text: `t${i}`, embedding: v });
      vectors[rec!.id] = v;
      (rec as unknown as { __v: Float32Array }).__v = v;
    }
    for (const opts of [
      { topK: 5, minScore: -1 },
      { topK: 10, minScore: 0.3 },
      { topK: 3, minScore: -1, sessionId: 's1' },
      { topK: 4, minScore: -1, sources: ['qa' as const] },
      { topK: 6, minScore: 0.1, excludeSources: ['fact' as const], sessionId: 's2' },
    ]) {
      const q = new Float32Array(16).map(() => rand());
      const got = store.search(q, opts);
      const expected = bruteSearch(store, q, opts);
      expect(got.map((h: RagHit) => h.record.id)).toEqual(expected.map((h) => h.id));
      got.forEach((h, i) => expect(h.score).toBeCloseTo(expected[i].score, 4));
    }

    // raw (non-normalized) vectors survive serialize roundtrip
    const file = store.serialize();
    const restored = VectorStore.fromFile(file);
    expect(restored.serialize().vectors).toEqual(file.vectors);
  });
});
