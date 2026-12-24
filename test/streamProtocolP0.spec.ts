/**
 * P0-4 / P0-5: stream termination semantics, model-token watchdogs, structured
 * error codes, HTTP Retry-After and endpoint cooldown classification.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LlmHttpError,
  LlmStreamError,
  chatStream,
  retryAfterMsFromHeader,
  type ChatMessage,
} from '../electron/llm/adapter';
import { FailureBook, streamWithFallback, type Endpoint } from '../electron/llm/router';

const msgs: ChatMessage[] = [{ role: 'user', content: 'q' }];

function sse(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

describe('chatStream termination & watchdogs', () => {
  let server: Server;
  let baseUrl: string;
  let handler: (res: import('node:http').ServerResponse) => void;

  beforeEach(async () => {
    handler = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
    };
    server = createServer((_req, res) => handler(res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  afterEach(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const cfg = () => ({ baseUrl, model: 'm', apiKey: 'k' });

  it('returns partial:true on finish_reason=length instead of silent clean stop', async () => {
    handler = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        sse({ choices: [{ delta: { content: '前半段答案' } }] }) +
          sse({ choices: [{ delta: {}, finish_reason: 'length' }] }) +
          'data: [DONE]\n\n',
      );
    };
    const r = await chatStream(cfg(), msgs, { onDelta: () => {} });
    expect(r.text).toBe('前半段答案');
    expect(r.finishReason).toBe('length');
    expect(r.partial).toBe(true);
    expect(r.warning).toBeTruthy();
  });

  it('throws EMPTY_RESPONSE on stop with zero content', async () => {
    handler = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
    };
    await expect(chatStream(cfg(), msgs, { onDelta: () => {} })).rejects.toMatchObject({
      name: 'LlmStreamError',
      code: 'EMPTY_RESPONSE',
    });
  });

  it('classifies reasoning-only length exhaustion as MAX_TOKENS_EXHAUSTED', async () => {
    handler = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        sse({ choices: [{ delta: { reasoning_content: '思考中…' } }] }) +
          sse({ choices: [{ delta: {}, finish_reason: 'length' }] }) +
          'data: [DONE]\n\n',
      );
    };
    await expect(chatStream(cfg(), msgs, { onDelta: () => {} })).rejects.toMatchObject({
      code: 'MAX_TOKENS_EXHAUSTED',
    });
  });

  it('preserves partial text on premature EOF (no [DONE], no finish_reason)', async () => {
    handler = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse({ choices: [{ delta: { content: '写到一半断了' } }] }));
    };
    const r = await chatStream(cfg(), msgs, { onDelta: () => {} });
    expect(r.partial).toBe(true);
    expect(r.finishReason).toBe('stream_closed');
    expect(r.text).toBe('写到一半断了');
  });

  it('times out on MODEL-token idle even when SSE keep-alive comments keep flowing', async () => {
    handler = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse({ choices: [{ delta: { content: '已输出的前半段' } }] }));
      const iv = setInterval(() => {
        res.write(': keep-alive ping\n\n');
      }, 20);
      const stop = () => clearInterval(iv);
      res.on('close', stop);
      res.on('finish', stop);
    };
    const deltas: string[] = [];
    const r = await chatStream(
      cfg(),
      msgs,
      { onDelta: (t) => deltas.push(t) },
      undefined,
      { idleTimeoutMs: 120 },
    );
    expect(deltas.join('')).toContain('已输出的前半段');
    expect(r.partial).toBe(true);
    expect(r.finishReason).toBe('timeout');
  });

  it('rejects FIRST_TOKEN_TIMEOUT via Promise.race even if reader.cancel() never settles', async () => {
    const neverStream = new ReadableStream<Uint8Array>({
      pull() {
        // never enqueues and never closes — simulates a wedged undici body read
      },
      cancel() {
        return new Promise<void>(() => {});
      },
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(neverStream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    ) as typeof fetch;
    try {
      const t0 = Date.now();
      await expect(
        chatStream(cfg(), msgs, { onDelta: () => {} }, undefined, { firstTokenTimeoutMs: 80 }),
      ).rejects.toMatchObject({ code: 'FIRST_TOKEN_TIMEOUT' });
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('propagates user cancellation as AbortError, never as a partial result', async () => {
    handler = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse({ choices: [{ delta: { content: 'abc' } }] }));
    };
    const ac = new AbortController();
    const p = chatStream(cfg(), msgs, {
      onDelta: () => ac.abort(),
    }, ac.signal, { idleTimeoutMs: 500 });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('parses Retry-After headers and exposes HTTP status on LlmHttpError', async () => {
    expect(retryAfterMsFromHeader('2')).toBe(2000);
    expect(retryAfterMsFromHeader('not-a-date')).toBeUndefined();
    handler = (_res) => {};
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response('{"error":"rate limit"}', { status: 429, headers: { 'Retry-After': '3' } }),
    ) as typeof fetch;
    try {
      const err = await chatStream(cfg(), msgs, { onDelta: () => {} }).catch((e) => e);
      expect(err).toBeInstanceOf(LlmHttpError);
      expect(err.status).toBe(429);
      expect(err.retryAfterMs).toBe(3000);
      expect(err.message).toMatch(/429/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('FailureBook classified cooldowns & streamWithFallback passthrough', () => {
  const a: Endpoint = { baseUrl: 'https://a/v1', model: 'a', label: 'a' };
  const b: Endpoint = { baseUrl: 'https://b/v1', model: 'b', label: 'b' };

  it('does not cool on prompt-specific HTTP 400, cools long on 401 and honors Retry-After', () => {
    let now = 10_000;
    const book = new FailureBook(60_000, () => now);
    book.markFailure(a, new LlmHttpError(400, 'bad prompt'));
    expect(book.isCooling(a)).toBe(false);

    book.markFailure(a, new LlmHttpError(401, 'bad key'));
    expect(book.isCooling(a)).toBe(true);
    now += 60_001;
    expect(book.isCooling(a)).toBe(true); // 10min auth cooldown outlives 60s transient

    book.markFailure(b, new LlmHttpError(429, 'rate', 5_000));
    expect(book.isCooling(b)).toBe(true);
    now += 5_100;
    expect(book.isCooling(b)).toBe(false);

    // Retry-After absurdly large (3600s) is clamped to 120s so it cannot blacklist a meeting
    book.markFailure(b, new LlmHttpError(429, 'rate', 3_600_000));
    now += 121_000;
    expect(book.isCooling(b)).toBe(false);
  });

  it('forwards temperature and propagates finishReason/partial/warning from attempts', async () => {
    let seenBodyTemp: number | undefined;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_url, init) => {
      seenBodyTemp = JSON.parse(String(init?.body)).temperature;
      return new Response(
        sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'length' }] }) + 'data: [DONE]\n\n',
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    }) as typeof fetch;
    try {
      const r = await streamWithFallback({
        endpoints: [a, b],
        messages: msgs,
        onDelta: () => {},
        temperature: 0.25,
      });
      expect(seenBodyTemp).toBe(0.25);
      expect(r.text).toBe('ok');
      expect(r.finishReason).toBe('length');
      expect(r.partial).toBe(true);
      expect(r.warning).toBeTruthy();
      expect(r.endpoint.label).toBe('a');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('fails over on LlmStreamError EMPTY_RESPONSE before any delta', async () => {
    const calls: string[] = [];
    const r = await streamWithFallback({
      endpoints: [a, b],
      messages: msgs,
      onDelta: () => {},
      attempt: async (ep) => {
        calls.push(ep.label);
        if (ep.label === 'a') throw new LlmStreamError('empty', 'EMPTY_RESPONSE');
        return { text: 'from-b', finishReason: 'stop' };
      },
    });
    expect(calls).toEqual(['a', 'b']);
    expect(r.text).toBe('from-b');
    expect(r.finishReason).toBe('stop');
  });
});
