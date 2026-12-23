import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RagService } from '../electron/rag/service';
import { VectorStore } from '../electron/rag/vector-store';

let dir: string;

function coldService(store: VectorStore): RagService {
  const svc = new RagService({
    userDataDir: dir,
    modelsDir: join(dir, 'models'),
    getSettings: () => ({
      enabled: true,
      model: 'bge-m3',
      topK: 3,
      minScore: 0.2,
      remoteHost: '',
      kbIndex: '', // machine without an external pre-chunked knowledge base
      tieredInjection: true,
    }),
  });
  (svc as unknown as { embedder: unknown }).embedder = {
    state: 'loading', // embedder still warming up — NOT ready
    ready: null,
    lastError: '',
    ensure: async () => undefined,
    embedOne: async () => new Float32Array(2),
    dispose: async () => undefined,
  };
  (svc as unknown as { store: VectorStore | null }).store = store;
  (svc as unknown as { storeLoaded: boolean }).storeLoaded = true;
  (svc as unknown as { ingestor: unknown }).ingestor = {};
  return svc;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-cold-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('RagService cold-start lexical fallback (vector store records, no embedder)', () => {
  it('recalls imported project docs while embedder is still loading', async () => {
    const store = new VectorStore('bge-m3', () => undefined);
    store.add({
      source: 'doc',
      ref: '远控项目总结.md',
      text: '在远控项目中我们设计了自定义 TCP 协议包头 0xFEFF 加 4 字节长度字段来解决粘包拆包问题。',
      embedding: new Float32Array(2),
    });
    store.add({
      source: 'doc',
      ref: '菜谱.txt',
      text: '红烧肉的做法是先炒糖色再放五花肉慢炖。',
      embedding: new Float32Array(2),
    });
    const r = await coldService(store).retrieve('远控项目自定义 TCP 协议怎么解决粘包？');
    expect(r.hits.length).toBeGreaterThan(0);
    expect(r.hits.some((h) => h.text.includes('0xFEFF'))).toBe(true);
    expect(r.hits.some((h) => h.text.includes('红烧肉'))).toBe(false);
    expect(r.tier.tier).not.toBe('none');
  });

  it('respects session isolation and refreshes its index when store mutates', async () => {
    const store = new VectorStore('bge-m3', () => undefined);
    store.add({
      source: 'doc',
      sessionId: 'session-A',
      ref: '私有笔记',
      text: '私有代号 AlphaStrike 只存在于 A 会话的私有笔记里。',
      embedding: new Float32Array(2),
    });
    const svc = coldService(store);
    const other = await svc.retrieve('AlphaStrike 是什么？', 'session-B');
    expect(other.hits.some((h) => h.text.includes('AlphaStrike'))).toBe(false);

    // add a global record after the first query — revision must invalidate cache
    store.add({
      source: 'doc',
      ref: '全局补充',
      text: 'AlphaStrike 是全局资料里定义的代号。',
      embedding: new Float32Array(2),
    });
    const afterAdd = await svc.retrieve('AlphaStrike 是什么？', 'session-B');
    expect(afterAdd.hits.some((h) => h.text.includes('全局资料里定义'))).toBe(true);
  });

  it('returns none for unrelated questions so the web fallback can still run', async () => {
    const store = new VectorStore('bge-m3', () => undefined);
    store.add({
      source: 'doc',
      ref: '远控.md',
      text: '远控项目使用自定义 TCP 协议处理粘包。',
      embedding: new Float32Array(2),
    });
    const r = await coldService(store).retrieve('Kubernetes HPA 扩容指标配置');
    expect(r.tier.tier).toBe('none');
    expect(r.hits).toEqual([]);
  });
});
