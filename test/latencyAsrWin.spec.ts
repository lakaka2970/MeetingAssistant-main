/**
 * The Windows ASR harness must MEASURE, not just run.
 *
 * Everything the upgrade guide's M0 depends on comes from this script's output
 * (appendix B items 1, 3 and 7), so a harness that silently reports zeros would
 * make every later A/B conclusion worthless. This drives it against a local
 * websocket that speaks the Aliyun run-task / result-generated protocol with a
 * KNOWN delay, and checks the reported e2e is that delay — plus the reported
 * overhead, the missing-pass warning and the JSON record.
 *
 * Skips when out/main/asrWorker.js is absent (a checkout that never built).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';

const root = join(__dirname, '..');
const workerPath = join(root, 'out', 'main', 'asrWorker.js');
const script = join(root, 'tools', 'latency-asr-win.mjs');
const built = existsSync(workerPath);

/**
 * Answer one utterance per pass after `delayMs`, with fixed text.
 *
 * The answer fires after `frames` of PCM rather than at a fixed frame count:
 * the worker closes its stream as soon as the local VAD sees the trailing
 * silence (≈300 ms hangover after the 1.38 s clip), so a sentence answered
 * later than that is dropped with the session. Five frames leaves the delay
 * measurable and still inside the open window.
 */
function mockAsr(delayMs: number, frames = 5) {
  const wss = new WebSocketServer({ port: 0 });
  const port = (wss.address() as { port: number }).port;
  /** every run-task payload this server received (P0-2 asserts on it) */
  const runTasks: Record<string, unknown>[] = [];
  wss.on('connection', (ws: WebSocket) => {
    let started = false;
    let spoken = 0;
    let answered = false;
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        spoken += 1;
        if (spoken >= frames && started && !answered) {
          answered = true;
          setTimeout(() => {
            if (ws.readyState !== ws.OPEN) return;
            ws.send(
              JSON.stringify({
                header: { event: 'result-generated', task_id: 't' },
                payload: {
                  output: {
                    sentence: { begin_time: 0, end_time: 500, text: '核心产品的优势是什么', sentence_end: true },
                  },
                },
              }),
            );
          }, delayMs);
        }
        return;
      }
      const msg = JSON.parse(String(data)) as { header?: { action?: string }; payload?: Record<string, unknown> };
      if (msg.header?.action === 'run-task') {
        runTasks.push((msg.payload ?? {}) as Record<string, unknown>);
        ws.send(JSON.stringify({ header: { event: 'task-started', task_id: 't' }, payload: {} }));
        started = true;
      } else if (msg.header?.action === 'finish-task') {
        ws.send(JSON.stringify({ header: { event: 'task-finished', task_id: 't' }, payload: {} }));
      }
    });
  });
  return {
    url: `ws://127.0.0.1:${port}`,
    runTasks,
    close: () => new Promise<void>((r) => wss.close(() => r())),
  };
}

function runHarness(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: root,
      env: { ...process.env, MC_RT_KEY: '' },
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    // warm-up + one 2.9 s clip + tail + the service delay, with headroom
    child.on('exit', (code) => resolve({ code, out }));
  });
}

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-asr-win-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!built)('tools/latency-asr-win.mjs', () => {
  it(
    'reports an e2e consistent with the service delay and writes the record',
    async () => {
      const mock = mockAsr(400);
      const outJson = join(dir, 'ab.json');
      const { code, out } = await runHarness([
        '--url',
        mock.url,
        '--passes',
        '1',
        '--timeout-ms',
        '20000',
        '--out',
        outJson,
        '--stream-mode',
        'per-utterance',
      ]);
      await mock.close();

      expect(out, out).toContain('ASR_E2E_OK');
      expect(code).toBe(0);

      const rec = JSON.parse(readFileSync(outJson, 'utf8')) as {
        segmentCount: number;
        passes: number;
        e2e: { p50: number };
        infer: { p50: number };
        overheadP50: number | null;
        samples: { text: string }[];
      };
      expect(rec.passes).toBe(1);
      expect(rec.segmentCount).toBe(1);
      expect(rec.samples[0].text).toContain('核心产品');
      // the mock answers 400 ms after the VAD-closed frame; e2e is measured from
      // the service-reported sentence end, so it can only be ≥ that delay
      expect(rec.e2e.p50).toBeGreaterThanOrEqual(300);
      expect(rec.e2e.p50).toBeLessThan(15_000);
      // streaming sets inferStartTs = speechEndTs by design (the service does
      // its own endpointing), so infer and e2e are the same number here — the
      // decomposition only separates them on the local audio-segment path
      expect(rec.overheadP50).toBe(0);
      expect(rec.infer.p50).toBe(rec.e2e.p50);
    },
    90_000,
  );

  it(
    'fails loudly when a pass produces no segment (a lost line is a result)',
    async () => {
      // a server that accepts the handshake and never answers
      const wss = new WebSocketServer({ port: 0 });
      const port = (wss.address() as { port: number }).port;
      wss.on('connection', (ws: WebSocket) => ws.on('message', () => undefined));
      const { code, out } = await runHarness([
        '--url',
        `ws://127.0.0.1:${port}`,
        '--passes',
        '1',
        '--timeout-ms',
        '5000',
      ]);
      await new Promise<void>((r) => wss.close(() => r()));
      expect(out).toContain('ASR_E2E_FAIL');
      expect(code).not.toBe(0);
    },
    90_000,
  );

  it(
    'drives the persistent run-task shape when asked (P0-2 switch is live)',
    async () => {
      const mock = mockAsr(100);
      const outJson = join(dir, 'ab-persistent.json');
      const { code, out } = await runHarness([
        '--url',
        mock.url,
        '--passes',
        '1',
        '--timeout-ms',
        '20000',
        '--out',
        outJson,
        '--stream-mode',
        'persistent',
      ]);
      await mock.close();
      expect(out, out).toContain('ASR_E2E_OK');
      expect(code).toBe(0);
      const params = (mock.runTasks[0] as { parameters?: Record<string, unknown> } | undefined)
        ?.parameters;
      expect(params?.max_sentence_silence).toBeGreaterThanOrEqual(200);
      expect(params?.heartbeat).toBe(true);
      expect(params?.multi_threshold_mode_enabled).toBe(true);
      const rec = JSON.parse(readFileSync(outJson, 'utf8')) as { streamMode: string };
      expect(rec.streamMode).toBe('persistent');
    },
    90_000,
  );

  it(
    'keeps the per-utterance frame free of the persistent parameters',
    async () => {
      const mock = mockAsr(100);
      const outJson = join(dir, 'ab-per-utterance.json');
      const { code, out } = await runHarness([
        '--url',
        mock.url,
        '--passes',
        '1',
        '--timeout-ms',
        '20000',
        '--out',
        outJson,
        '--stream-mode',
        'per-utterance',
      ]);
      await mock.close();
      expect(out, out).toContain('ASR_E2E_OK');
      expect(code).toBe(0);
      const params = (mock.runTasks[0] as { parameters?: Record<string, unknown> } | undefined)
        ?.parameters;
      expect(params).not.toHaveProperty('max_sentence_silence');
      expect(params).not.toHaveProperty('heartbeat');
      const rec = JSON.parse(readFileSync(outJson, 'utf8')) as { streamMode: string };
      expect(rec.streamMode).toBe('per-utterance');
    },
    90_000,
  );
});
