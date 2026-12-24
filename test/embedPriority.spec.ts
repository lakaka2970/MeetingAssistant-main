/**
 * P0-2: EmbedClient self-healing after a ready-state crash, interactive lane
 * priority over background ingest, queue-inclusive timeouts and embedOne
 * single-flight.
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { forkSpy } = vi.hoisted(() => ({ forkSpy: vi.fn() }));
vi.mock('electron', () => ({ utilityProcess: { fork: forkSpy } }));

import { EmbedClient } from '../electron/rag/embedClient';

class FakeChild extends EventEmitter {
  messages: Record<string, unknown>[] = [];
  exited = false;
  postMessage(msg: Record<string, unknown>): void {
    this.messages.push(msg);
  }
  kill(): void {
    if (this.exited) return;
    this.exited = true;
    this.emit('exit', 0);
  }
  goReady(modelKey: string): void {
    this.emit('message', { type: 'ready', modelKey, dim: 4, source: 'local' });
  }
  replyEmbed(reqId: number, fill = 1): void {
    const vec = new Float32Array([fill, 0, 0, 0]);
    this.emit('message', {
      type: 'embedResult',
      reqId,
      vectors: [Buffer.from(vec.buffer).toString('base64')],
      ms: 1,
    });
  }
  embedMsgs(): { reqId: number }[] {
    return this.messages.filter((m) => m.type === 'embed') as { reqId: number }[];
  }
}

describe('EmbedClient resilience & priority lanes', () => {
  beforeEach(() => {
    forkSpy.mockReset();
  });

  it('recovers from a crash AFTER ready via a fresh ensure()', async () => {
    const c1 = new FakeChild();
    forkSpy.mockReturnValueOnce(c1);
    const client = new EmbedClient();
    const p1 = client.ensure({ modelKey: 'm1', modelsDir: 'x' });
    c1.goReady('m1');
    await p1;
    expect(client.state).toBe('ready');

    c1.exited = true;
    c1.emit('exit', 1);
    expect(client.state).toBe('error');

    const c2 = new FakeChild();
    forkSpy.mockReturnValueOnce(c2);
    const p2 = client.ensure({ modelKey: 'm1', modelsDir: 'x' });
    expect(forkSpy).toHaveBeenCalledTimes(2);
    c2.goReady('m1');
    await expect(p2).resolves.toMatchObject({ modelKey: 'm1' });
    expect(client.state).toBe('ready');
  });

  it('serves interactive queries ahead of already-queued background batches', async () => {
    const client = new EmbedClient();
    const child = new FakeChild();
    forkSpy.mockReturnValueOnce(child);
    const readyP = client.ensure({ modelKey: 'm1', modelsDir: 'x' });
    child.goReady('m1');
    await readyP;

    const b1 = client.embed(['bg-1'], 10_000, 'background');
    const b2 = client.embed(['bg-2'], 10_000, 'background');
    const q1 = client.embedOne('query-live', 10_000, 'interactive');
    void Promise.all([b1, b2, q1]).catch(() => {});

    expect(child.embedMsgs().length).toBe(1);
    child.replyEmbed(child.embedMsgs()[0].reqId, 1);
    // after B1 finishes, the interactive query must dispatch before B2
    expect(child.embedMsgs().length).toBe(2);
    child.replyEmbed(child.embedMsgs()[1].reqId, 2);
    expect(child.embedMsgs().length).toBe(3);
    child.replyEmbed(child.embedMsgs()[2].reqId, 3);

    const [r1, r2, rq] = await Promise.all([b1, b2, q1]);
    expect(r1[0][0]).toBe(1);
    expect(rq[0]).toBe(2);
    expect(r2[0][0]).toBe(3);
  });

  it('applies timeout while an item is still QUEUED (and never posts it later)', async () => {
    vi.useFakeTimers();
    try {
      const client = new EmbedClient();
      const child = new FakeChild();
      forkSpy.mockReturnValueOnce(child);
      const readyP = client.ensure({ modelKey: 'm1', modelsDir: 'x' });
      child.goReady('m1');
      await readyP;

      const b1 = client.embed(['slow-bg'], 60_000, 'background');
      void b1.catch(() => {});
      const timed = client.embed(['stuck-query'], 100, 'interactive');
      const assertion = expect(timed).rejects.toThrow(/timed out after 100ms.*started=false/);
      await vi.advanceTimersByTimeAsync(150);
      await assertion;

      // stuck-query timed out before ever being posted to the worker
      expect(child.embedMsgs().length).toBe(1);
      child.replyEmbed(child.embedMsgs()[0].reqId);
      await b1;
      expect(child.embedMsgs().length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces concurrent embedOne calls for identical text into one worker request', async () => {
    const client = new EmbedClient();
    const child = new FakeChild();
    forkSpy.mockReturnValueOnce(child);
    const readyP = client.ensure({ modelKey: 'm1', modelsDir: 'x' });
    child.goReady('m1');
    await readyP;

    const p1 = client.embedOne('same question');
    const p2 = client.embedOne('same question');
    expect(child.embedMsgs().length).toBe(1);
    child.replyEmbed(child.embedMsgs()[0].reqId, 7);
    const [v1, v2] = await Promise.all([p1, p2]);
    expect(v1[0]).toBe(7);
    expect(v2[0]).toBe(7);
    expect(child.embedMsgs().length).toBe(1);
  });
});
