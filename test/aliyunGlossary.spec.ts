/**
 * P1-1 on the wire: the term list reaches `run-task` as `input.context`, and
 * nothing else does.
 *
 * The dangerous half is the guard. The cloud endpoint answers an unknown
 * parameter with `task-failed`, which loses the whole sentence rather than one
 * word — so a local-sidecar-only field must never appear on a wss:// request,
 * and `input.context` must never go to a paraformer model. Both are asserted
 * against the actual frames a session sends.
 */
import { describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { AliyunRealtimeEngine, buildRunTaskPayload } from '../electron/asr/aliyunRealtimeEngine';

interface Captured {
  runTask: Record<string, unknown> | null;
}

/** a server that records the run-task frame and lets the session start */
async function withServer(
  fn: (url: string, captured: Captured) => Promise<void>,
): Promise<void> {
  const wss = new WebSocketServer({ port: 0 });
  const port = (wss.address() as { port: number }).port;
  const captured: Captured = { runTask: null };
  wss.on('connection', (ws: WebSocket) => {
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(String(data)) as { header?: { action?: string } };
      if (msg.header?.action === 'run-task') {
        captured.runTask = msg as unknown as Record<string, unknown>;
        ws.send(JSON.stringify({ header: { event: 'task-started', task_id: 't' }, payload: {} }));
      } else if (msg.header?.action === 'finish-task') {
        // answer, or close() waits out its full 5 s finish timeout
        ws.send(JSON.stringify({ header: { event: 'task-finished', task_id: 't' }, payload: {} }));
        ws.close();
      }
    });
  });
  try {
    await fn(`ws://127.0.0.1:${port}`, captured);
  } finally {
    await new Promise<void>((r) => wss.close(() => r()));
  }
}

async function openAndCapture(
  url: string,
  captured: Captured,
  model: string,
  glossary?: { contextText?: string; hotwords?: string[] },
): Promise<Record<string, unknown>> {
  const eng = await AliyunRealtimeEngine.load({ baseUrl: url, model, apiKey: '' });
  const session = eng.openSession(
    { onPartial: () => undefined, onSentence: () => undefined, onError: () => undefined },
    { language: 'chinese', glossary },
  );
  // ready fires when the service says task-started; poll rather than sleep
  for (let i = 0; i < 100 && !captured.runTask; i++) await new Promise((r) => setTimeout(r, 20));
  await session.close();
  if (!captured.runTask) throw new Error('run-task was never sent');
  return captured.runTask;
}

describe('run-task glossary payload', () => {
  it('sends fun-asr the term list as input.context', () => {
    // a cloud-shaped endpoint: it must NOT receive the sidecar's hotwords field
    const frame = buildRunTaskPayload(
      { baseUrl: 'wss://ws.cn-beijing.aliyuncs.com/api-ws/v1/inference', model: 'fun-asr-realtime' },
      't1',
      { language: 'chinese', glossary: { contextText: 'Redis', hotwords: ['Redis'] } },
    ) as { payload: { input?: { context?: unknown }; parameters?: Record<string, unknown> } };
    expect(frame.payload.input?.context).toEqual([
      { role: 'user', type: 'input_text', text: 'Redis' },
    ]);
    expect(frame.payload.parameters?.hotwords).toBeUndefined();
  });

  it('never sends input.context to paraformer (the service fails the task)', () => {
    const frame = buildRunTaskPayload(
      { baseUrl: 'wss://ws.cn-beijing.aliyuncs.com/api-ws/v1/inference', model: 'paraformer-realtime-v2' },
      't2',
      { glossary: { contextText: 'Redis' } },
    ) as { payload: { input?: { context?: unknown } } };
    expect(frame.payload.input?.context).toBeUndefined();
  });

  it('passes hotwords to a LOCAL endpoint only', async () => {
    await withServer(async (url, captured) => {
      const frame = await openAndCapture(url, captured, 'fun-asr-nano', {
        contextText: 'Redis',
        hotwords: ['Redis', 'NMS'],
      });
      const payload = frame.payload as { parameters?: { hotwords?: string[] } };
      // the sidecar understands `parameters.hotwords`; this URL is 127.0.0.1
      expect(payload.parameters?.hotwords).toEqual(['Redis', 'NMS']);
    });
  });

  it('drops the hotword parameter entirely when no list was supplied', async () => {
    await withServer(async (url, captured) => {
      const frame = await openAndCapture(url, captured, 'fun-asr-nano', { contextText: 'Redis' });
      const payload = frame.payload as { parameters?: Record<string, unknown> };
      expect(payload.parameters).not.toHaveProperty('hotwords');
    });
  });
});
