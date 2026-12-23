/**
 * KB-1: the recall block is budgeted by confidence, and the tier travels with
 * the result so the prompt can choose its wording.
 *
 * Why this test exists at the service boundary rather than only on the pure
 * planner: the whole defect was that `retrieve` accepted dense hits down to
 * minScore 0.2 and the prompt then called them 「事实依据」. The decision has to
 * be made where the raw scores still exist — after RRF the score is a rank
 * fusion number, not a cosine, and cannot be thresholded.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RagService } from '../electron/rag/service';
import { VectorStore } from '../electron/rag/vector-store';

let dir: string;

/** the unit vector at `cos` degrees from the query direction (dim 0) */
function atCosine(cos: number): Float32Array {
  const v = new Float32Array(2);
  v[0] = cos;
  v[1] = Math.sqrt(Math.max(0, 1 - cos * cos));
  return v;
}

/** the query itself: dim 0 = 1 */
const QUERY_VEC = new Float32Array([1, 0]);

function service(over: { tiered?: boolean } = {}): RagService {
  const svc = new RagService({
    userDataDir: dir,
    modelsDir: join(dir, 'models'),
    getSettings: () => ({
      enabled: true,
      model: 'bge-m3',
      topK: 3,
      minScore: 0.2,
      remoteHost: '',
      kbIndex: '',
      tieredInjection: over.tiered,
    }),
  });
  // stand-ins for the lazily spawned embed worker, so retrieval can be exercised
  // without ONNX: exactly one query vector, a store we control
  const store = new VectorStore('bge-m3', () => undefined);
  (svc as unknown as { embedder: unknown }).embedder = {
    state: 'ready',
    ready: { dim: 8, source: 'local', loadMs: 0 },
    lastError: '',
    ensure: async () => undefined,
    embedOne: async () => QUERY_VEC,
    dispose: async () => undefined,
  };
  (svc as unknown as { store: VectorStore | null }).store = store;
  (svc as unknown as { storeLoaded: boolean }).storeLoaded = true;
  (svc as unknown as { ingestor: unknown }).ingestor = {};
  return svc;
}

/** store one chunk whose cosine against QUERY_VEC is exactly `cos` */
function seed(svc: RagService, text: string, cos: number): void {
  const store = (svc as unknown as { store: VectorStore }).store;
  store.add({ source: 'doc', ref: 'a.md', text, embedding: atCosine(cos) });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-tier-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('RagService.retrieve — tiered recall', () => {
  it('keeps the raw cosine, which RRF cannot reconstruct', async () => {
    const svc = service();
    seed(svc, '线程池的核心参数有 corePoolSize、maximumPoolSize。', 1);
    const r = await svc.retrieve('线程池的核心参数是什么');
    expect(r.hits.length).toBe(1);
    expect(r.tier.tier).toBe('strong');
    expect(r.hits[0].cosine).toBeCloseTo(1, 3);
    // the fused score stays the wire-format number it always was
    expect(r.hits[0].score).toBeGreaterThan(0);
  });

  it('says none and returns no hits for an unrelated question', async () => {
    const svc = service();
    // above the 0.2 recall floor, below the weak bar: the old code shipped this
    seed(svc, '无关的资料内容', 0.24);
    const r = await svc.retrieve('线程池的核心参数是什么');
    expect(r.tier.tier).toBe('none');
    expect(r.tier.wording).toBe('none');
    // whatever the minScore floor let through must not reach the prompt
    expect(r.hits).toEqual([]);
  });

  it('marks a mid-confidence hit weak with the smaller budget', async () => {
    const svc = service();
    seed(svc, '另一段几乎不相关的文字', 0.48);
    const r = await svc.retrieve('线程池的核心参数是什么');
    expect(r.tier.tier).toBe('weak');
    expect(r.tier.wording).toBe('advisory');
    expect(r.tier.budgetChars).toBe(600);
  });

  it('is the status quo when tiered injection is switched off', async () => {
    const svc = service({ tiered: false });
    seed(svc, '无关的资料内容', 0.24);
    const r = await svc.retrieve('线程池的核心参数是什么');
    expect(r.tier).toEqual({ tier: 'strong', budgetChars: 2000, wording: 'authoritative' });
  });

  it('reports none when no embedder is ready and no KB is bound', async () => {
    const svc = service();
    (svc as unknown as { embedder: { state: string } }).embedder.state = 'idle';
    const r = await svc.retrieve('线程池的核心参数是什么');
    expect(r.hits).toEqual([]);
    expect(r.tier.tier).toBe('none');
  });

  it('does not return a blocked KB block: no injection must mean no hits', async () => {
    // the web fallback keys off "nothing was injected"; returning KB text whose
    // tier says none would suppress the search and inject nothing at all
    const svc = service();
    (svc as unknown as { embedder: { state: string } }).embedder.state = 'idle';
    const chunk = { text: '完全无关的一段资料', ref: 'X §1', conflicting: false };
    (svc as unknown as { kb: Record<string, unknown> }).kb = {
      search: () => [chunk],
      state: { loaded: true, chunks: 1, docs: 1, aliases: 0, error: '', file: '' },
      needsReload: () => false,
    };
    const r = await svc.retrieve('线程池的核心参数是什么');
    expect(r.tier.tier).toBe('none');
    expect(r.hits).toEqual([]);
    expect(r.conflicts).toEqual([]);
  });
});

describe('the production settings closure', () => {
  it('passes rag.tieredInjection into the service', async () => {
    // The switch is dead if main's getSettings() forgets the field: the service
    // then always sees `undefined`, treats it as "on", and 设置 → 知识库 →
    // 分档注入 silently does nothing. Tests that build their own settings would
    // never notice, so the real closure is read out of main.ts.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('getSettings: () => ({'));
    const closure = block.slice(0, block.indexOf('})') + 2);
    expect(closure).toContain('tieredInjection');
  });
});

describe('recordsForGlossary on a cold start', () => {
  it('reads the index file instead of returning nothing before the embedder warms', async () => {
    // startMainApp calls startAsr() BEFORE rag.ensureReady(), so on the first
    // session of every boot `storeLoaded` is false. Returning [] there meant the
    // term list was empty exactly when users first notice the feature.
    const { writeIndexFileAtomic } = await import('../electron/rag/service');
    const { join } = await import('node:path');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const dir2 = mkdtempSync(join(tmpdir(), 'mc-cold-'));
    try {
      const idxDir = join(dir2, 'rag');
      mkdirSync(idxDir, { recursive: true });
      const store = new VectorStore('bge-m3', () => undefined);
      store.add({ source: 'doc', ref: 'a.md', text: '用 Redis 做缓存', embedding: atCosine(1) });
      writeIndexFileAtomic(join(idxDir, 'index.json'), JSON.stringify(store.serialize()));
      const svc = new RagService({
        userDataDir: dir2,
        modelsDir: join(dir2, 'models'),
        getSettings: () => ({ enabled: true, model: 'bge-m3', topK: 3, minScore: 0.2, remoteHost: '', kbIndex: '' }),
      });
      // deliberately NOT ready and NOT loaded
      expect((svc as unknown as { storeLoaded: boolean }).storeLoaded).toBe(false);
      expect(svc.recordsForGlossary(10)).toContain('用 Redis 做缓存');
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});
