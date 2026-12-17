import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';

it('receives Electron message events and replies through the embedding worker parent port', async () => {
  const parentPort = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  vi.stubGlobal('process', Object.assign(Object.create(process), { parentPort }));
  try {
    await import('../electron/rag/embedWorker');

    // An embed before init exercises both directions without loading a model.
    parentPort.emit('message', { data: { type: 'embed', reqId: 42, texts: ['test'] } });
    expect(parentPort.postMessage).toHaveBeenCalledWith({
      type: 'error',
      reqId: 42,
      message: 'embed worker not initialized',
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
