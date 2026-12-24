/**
 * P1-1 / P1-2: cold-start and failure lexical QA + facts, literal QA not gated
 * out by cosine 0.55 prefilter, and hot-path lexical fusion preserving cosine.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RagService } from '../electron/rag/service';
import { VectorStore } from '../electron/rag/vector-store';

let dir: string;

function makeService(embedOne: () => Promise<Float32Array>, state = 'ready'): { svc: RagService; store: VectorStore } {
  const svc = new RagService({
    userDataDir: dir,
    modelsDir: join(dir, 'models'),
    getSettings: () => ({
      enabled: true,
      model: 'bge-m3',
      topK: 4,
      minScore: 0.2,
      remoteHost: '',
      kbIndex: '',
      tieredInjection: true,
    }),
  });
  const store = new VectorStore('bge-m3', () => undefined);
  (svc as unknown as { embedder: unknown }).embedder = {
    state,
    ready: { dim: 2, source: 'local', loadMs: 0 },
    lastError: '',
    ensure: async () => undefined,
    embedOne,
    dispose: async () => undefined,
  };
  (svc as unknown as { store: VectorStore | null }).store = store;
  (svc as unknown as { storeLoaded: boolean }).storeLoaded = true;
  (svc as unknown as { ingestor: unknown }).ingestor = {};
  return { svc, store };
}

function addQa(store: VectorStore, question: string, answer: string, embedding: Float32Array): void {
  store.add({
    source: 'qa',
    ref: '面试QA.md',
    text: `问：${question}\n\n答：${answer}`,
    metadata: { qa: true, question, answer },
    embedding,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-deg-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('cold start and degraded retrieval', () => {
  it('cold start returns literal lexical QA and lexical facts without injecting QA twice into hits', async () => {
    const { svc, store } = makeService(async () => new Float32Array([1, 0]), 'loading');
    addQa(store, '线程池核心参数有哪些', '核心线程数、最大线程数和阻塞队列', new Float32Array(2));
    store.add({
      source: 'fact',
      text: '我主导设计了远控自定义协议包头结构',
      embedding: new Float32Array(2),
    });
    const r = await svc.retrieve('线程池核心参数有哪些？');
    expect(r.qa.length).toBe(1);
    expect(r.qa[0].exact).toBe(true);
    expect(r.qa[0].answer).toContain('核心线程数');
    expect(r.hits.some((h) => h.text.includes('问：线程池核心参数'))).toBe(false);

    const rf = await svc.retrieve('远控自定义协议包头是谁主导设计的');
    expect(rf.facts.length).toBeGreaterThan(0);
  });

  it('hot path literal QA is NOT screened out when its embedding cosine is below 0.55 (even 0)', async () => {
    // Query vector [1,0], QA vector [0,1] → cosine = 0. Literal match must still win.
    const { svc, store } = makeService(async () => new Float32Array([1, 0]), 'ready');
    addQa(store, '微服务链路追踪怎么接入', '通过 OpenTelemetry 上报 span 到 Jaeger', new Float32Array([0, 1]));
    const r = await svc.retrieve('微服务链路追踪怎么接入？');
    expect(r.qa.length).toBe(1);
    expect(r.qa[0].exact).toBe(true);
  });

  it('falls back to store lexical + QA + facts (not just external KB) when embedOne fails', async () => {
    const { svc, store } = makeService(async () => {
      throw new Error('embed timed out after 2500ms');
    }, 'ready');
    store.add({
      source: 'doc',
      ref: '项目.md',
      text: '粘包拆包怎么解决：远控项目采用自定义 TCP 协议包头 0xFEFF 解决粘包拆包问题',
      embedding: new Float32Array([1, 0]),
    });
    addQa(store, '粘包拆包怎么解决', '用固定包头加长度字段', new Float32Array([1, 0]));

    const r = await svc.retrieve('粘包拆包怎么解决');
    expect(r.hits.some((h) => h.text.includes('0xFEFF'))).toBe(true);
    expect(r.qa.length).toBe(1);
  });

  it('fuses hot-path lexical hits while keeping raw cosine and lifting lexical tier', async () => {
    const { svc, store } = makeService(async () => new Float32Array([1, 0]), 'ready');
    // cosine below minScore (0.1 < 0.2) so dense search misses it, but literal overlap high
    store.add({
      source: 'doc',
      ref: '选型.md',
      text: '非极大值抑制 NMS 阈值选择：置信度阈值与 IoU 阈值的取舍标准详解',
      embedding: new Float32Array([0.1, Math.sqrt(1 - 0.01)]),
    });
    const r = await svc.retrieve('非极大值抑制阈值选择的标准');
    expect(r.hits.some((h) => h.text.includes('IoU'))).toBe(true);
    expect(r.tier.tier).not.toBe('none');

    // And a chunk in BOTH channels keeps its dense cosine property on the merged view
    store.add({
      source: 'doc',
      ref: 'nms2.md',
      text: '非极大值抑制阈值的完整定义与公式',
      embedding: new Float32Array([1, 0]),
    });
    const r2 = await svc.retrieve('非极大值抑制阈值的定义');
    const shared = r2.hits.find((h) => h.text.includes('nms2') || h.ref === 'nms2.md');
    expect(shared?.cosine).toBeDefined();
  });

  it('lexical-only hits reach final topK even when dense topK is saturated by high-cosine non-matches', async () => {
    const { svc, store } = makeService(async () => new Float32Array([1, 0]), 'ready');
    for (let i = 0; i < 20; i++) {
      store.add({
        source: 'doc',
        ref: `generic${i}.md`,
        text: `通用架构设计原则与团队协作流程说明第${i}节，讨论日常开发规范与代码评审。`,
        embedding: new Float32Array([1, 0]),
      });
    }
    store.add({
      source: 'doc',
      ref: 'target.md',
      text: '星枢网关限流令牌桶参数调优：在生产环境结合监控指标做了专项实践，核心结论是控制参数并保留回滚开关。',
      embedding: new Float32Array([0, 1]),
    });
    const r = await svc.retrieve('请问星枢网关限流令牌桶参数调优是怎么做的');
    expect(r.hits.some((h) => h.ref === 'target.md')).toBe(true);
  });
});
