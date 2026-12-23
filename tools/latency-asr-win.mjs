/**
 * Windows ASR end-to-end harness (M0, tools/latency-asr-local.sh's Windows
 * counterpart).
 *
 * Why a separate script: the Linux one drives the REAL chain through PipeWire,
 * a desktop session and `~/.config/MeetingAssistant`; none of that exists here.
 * Without a baseline on this machine, "is persistent streaming faster", "how
 * much slower is local Fun-ASR on CPU" and "did the knob help" are all guesses —
 * which is exactly what the upgrade guide forbids (appendix B items 1, 3 and 7
 * are unanswered for that reason).
 *
 * What it measures, in the app's own terms:
 *   e2e   = inferEndTs − speechEndTs   (how long the user waits after the line ends)
 *   infer = inferEndTs − inferStartTs  (engine time)
 * The gap between them is queueing + timestamp reconstruction, not model speed —
 * the same decomposition `[worker] seg ... infer=Nms` / `[asr] #N ... e2e Nms`
 * print in a real run, but read from the worker's own message instead of parsed
 * out of a log, so nothing depends on log formatting.
 *
 * Usage (cloud, same env as `npm run smoke:asr:realtime`):
 *   MC_RT_URL=wss://… MC_RT_KEY=… node tools/latency-asr-win.mjs --passes 5
 *   … --stream-mode persistent   (P0-2 A/B; default per-utterance)
 * Local sidecar (start it first; model may be either one):
 *   node tools/latency-asr-win.mjs --backend local --passes 5
 * Both, and write an A/B record:
 *   node tools/latency-asr-win.mjs --out local-tuning/ab/2026-12-23.json
 *
 * Requires `npm run build` (drives out/main/asrWorker.js).
 */
import { Worker } from 'worker_threads';
import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { homedir } from 'os';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const workerPath = join(root, 'out', 'main', 'asrWorker.js');

// ---------- args ----------

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

const PASSES = Math.max(1, Number(arg('passes', 5)) | 0);
const GAP_MS = Math.max(0, Number(arg('gap-ms', 1500)) | 0);
const WAV = resolve(arg('wav', join(root, 'resources', 'test-audio', 'asr-test-zh.wav')));
const OUT = arg('out', '');
const LANGUAGE = arg('language', 'auto');
const TIMEOUT_MS = Math.max(5_000, Number(arg('timeout-ms', 40_000)) | 0);

function fail(msg) {
  console.error(`ASR_E2E_FAIL: ${msg}`);
  process.exit(1);
}

if (!existsSync(workerPath)) fail('out/main/asrWorker.js missing — run `npm run build` first');
if (!existsSync(WAV)) fail(`clip not found: ${WAV}`);

// ---------- backend resolution (env beats the app's own settings) ----------

/** the app's settings.json, so a plain run measures THIS machine's config */
function appSettings() {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : join(homedir(), '.config');
  const candidates = [join(base, 'MeetingAssistant', 'settings.json')];
  if (process.env.MC_USERDATA) candidates.unshift(join(process.env.MC_USERDATA, 'settings.json'));
  for (const p of candidates) {
    try {
      if (existsSync(p)) return JSON.parse(readFileSync(p, 'utf8'));
    } catch {
      /* a corrupt/hand-edited file just means "no defaults from here" */
    }
  }
  return null;
}

function resolveBackend() {
  const s = appSettings();
  const want = (arg('backend', '') || process.env.MC_ASR_BACKEND || '').trim();
  const isLocal = want === 'local' || want === 'local-realtime';
  if (want && !isLocal && want !== 'cloud-realtime' && want !== 'cloud') {
    fail(`unknown --backend ${want} (local | cloud-realtime)`);
  }
  if (isLocal) {
    return {
      label: `local sidecar / ${arg('model', s?.asr?.localRealtime?.model ?? 'fun-asr-nano')}`,
      cloud: {
        baseUrl: arg('url', 'ws://127.0.0.1:10097'),
        model: arg('model', s?.asr?.localRealtime?.model ?? 'fun-asr-nano'),
        apiKey: '',
      },
    };
  }
  // cloud: explicit env/args first, then whatever this machine is configured for
  const baseUrl = arg('url', process.env.MC_RT_URL || s?.asr?.realtime?.baseUrl || '');
  const apiKey = process.env.MC_RT_KEY || '';
  const model = arg('model', process.env.MC_RT_MODEL || s?.asr?.realtime?.model || 'fun-asr-realtime');
  if (!baseUrl) fail('no cloud endpoint: set MC_RT_URL (or configure asr.realtime in the app)');
  if (/^wss:\/\//.test(baseUrl) && !apiKey) {
    // the stored key is encrypted; only the env can supply plaintext
    fail('cloud streaming ASR needs a plaintext key: export MC_RT_KEY in your own shell');
  }
  return { label: `cloud / ${model}`, cloud: { baseUrl, model, apiKey } };
}

const backend = resolveBackend();

/**
 * P0-2: which streaming lifecycle to drive. Explicit flag > this machine's
 * saved setting > the safe default. Same parsing rule as the app: anything
 * other than the exact `persistent` string is the status-quo `per-utterance`.
 */
function resolveStreamMode() {
  const s = appSettings();
  const raw = (arg('stream-mode', '') || s?.asr?.streamMode || 'per-utterance').trim();
  if (raw !== 'per-utterance' && raw !== 'persistent') {
    fail(`unknown --stream-mode ${raw} (per-utterance | persistent)`);
  }
  return raw;
}
const STREAM_MODE = resolveStreamMode();

// ---------- wav -> float32 (16 kHz mono 16-bit, or nothing) ----------

function loadWav(path) {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not a RIFF/WAVE file');
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let dataOff = -1;
  let dataLen = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(off + 10);
      rate = buf.readUInt32LE(off + 12);
      bits = buf.readUInt16LE(off + 22);
    } else if (id === 'data') {
      dataOff = off + 8;
      dataLen = Math.min(len, buf.length - dataOff);
      break;
    }
    off += 8 + len + (len % 2);
  }
  if (dataOff < 0) throw new Error('no data chunk');
  if (channels !== 1 || rate !== 16000 || bits !== 16) {
    throw new Error(`expected 16 kHz mono 16-bit PCM, got ${rate} Hz / ${channels} ch / ${bits} bit`);
  }
  const n = Math.floor(dataLen / 2);
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) pcm[i] = buf.readInt16LE(dataOff + i * 2) / 32768;
  return pcm;
}

const clip = loadWav(WAV);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1600; // 100 ms at 16 kHz
const TAIL_MS = 1200; // trailing silence so the local VAD closes the line

// ---------- one worker, N passes ----------

const worker = new Worker(workerPath);
/** per-pass results, in completion order */
const passes = [];
let current = null;
let ready = false;
let fatal = null;

worker.on('message', (m) => {
  if (m.type === 'ready') {
    ready = true;
    return;
  }
  if (m.type === 'error') {
    console.error(`[worker] error fatal=${m.fatal}: ${m.message}`);
    if (m.fatal) fatal = m.message;
    return;
  }
  if (m.type !== 'segment' || !current) return;
  current.segments.push({
    text: m.text,
    audioMs: m.audioMs,
    e2e: m.inferEndTs - m.speechEndTs,
    infer: m.inferEndTs - m.inferStartTs,
  });
});
worker.on('error', (e) => {
  fatal = `worker crashed: ${e.message}`;
});

worker.postMessage({
  type: 'init',
  backend: 'cloud-realtime',
  modelsDir: '',
  modelId: '',
  ep: ['cpu'],
  language: LANGUAGE,
  cloud: backend.cloud,
  streamMode: STREAM_MODE,
});

for (let waited = 0; !ready && !fatal; waited += 50) {
  if (waited > 15_000) fail('worker never became ready');
  await sleep(50);
}
if (fatal) fail(fatal);

/** feed one clip in real time, then trailing silence; return its segments */
async function play(pass) {
  current = { index: pass, segments: [] };
  const startAt = Date.now();
  for (let off = 0; off < clip.length; off += FRAME) {
    const frame = clip.subarray(off, Math.min(off + FRAME, clip.length));
    // real-time pacing: e2e is measured off capture timestamps, so feeding
    // faster than the service consumes would report a latency nobody sees
    worker.postMessage({ type: 'pcm', pcm: frame.slice(), captureTs: Date.now(), channel: 'them' });
    await sleep(100);
  }
  const tailFrames = Math.ceil(TAIL_MS / 100);
  for (let i = 0; i < tailFrames; i++) {
    worker.postMessage({ type: 'pcm', pcm: new Float32Array(FRAME), captureTs: Date.now(), channel: 'them' });
    await sleep(100);
  }
  // one sentence per pass; wait for it, then let the session settle so the next
  // pass pays its own open/close (that handshake is what P0-2 proposes to remove)
  for (let waited = 0; !current.segments.length; waited += 100) {
    if (Date.now() - startAt > TIMEOUT_MS) break;
    await sleep(100);
  }
  const out = current;
  current = null;
  return out.segments;
}

console.log(`latency-asr-win: ${backend.label} (streamMode=${STREAM_MODE})`);
console.log(`clip: ${WAV} (${(clip.length / 16000).toFixed(2)} s), passes: ${PASSES}, gap: ${GAP_MS} ms\n`);

for (let i = 1; i <= PASSES; i++) {
  if (fatal) break;
  const segs = await play(i);
  for (const s of segs) passes.push({ pass: i, ...s });
  const best = segs.reduce((a, s) => (!a || s.e2e < a.e2e ? s : a), null);
  console.log(
    `pass ${i}: ${
      best ? `e2e=${best.e2e}ms infer=${best.infer}ms audio=${best.audioMs}ms  「${best.text.slice(0, 40)}」` : 'NO SEGMENT'
    }`,
  );
  if (i < PASSES) await sleep(GAP_MS);
}

worker.postMessage({ type: 'flush' });
await sleep(2500);
worker.postMessage({ type: 'shutdown' });
await sleep(300);
await worker.terminate();

if (fatal) fail(fatal);

// ---------- summary ----------

const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  // nearest-rank: with 5 samples p95 must not silently equal the maximum
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const e2e = passes.map((p) => p.e2e);
const infer = passes.map((p) => p.infer);
const missing = PASSES - passes.length;

const summary = {
  at: new Date().toISOString(),
  platform: `${process.platform} ${process.arch}`,
  backend: backend.label,
  streamMode: STREAM_MODE,
  cloud: {
    baseUrl: backend.cloud.baseUrl.replace(/[?].*$/, ''),
    model: backend.cloud.model,
  },
  clip: WAV,
  clipSec: Number((clip.length / 16000).toFixed(2)),
  passes: PASSES,
  segmentCount: passes.length,
  missing,
  e2e: { p50: pct(e2e, 50), p95: pct(e2e, 95), min: e2e.length ? Math.min(...e2e) : null, max: e2e.length ? Math.max(...e2e) : null },
  infer: { p50: pct(infer, 50), p95: pct(infer, 95), min: infer.length ? Math.min(...infer) : null, max: infer.length ? Math.max(...infer) : null },
  /** queueing + timestamp reconstruction, not model speed */
  overheadP50: pct(e2e, 50) !== null && pct(infer, 50) !== null ? pct(e2e, 50) - pct(infer, 50) : null,
  samples: passes,
};

console.log('\n=== summary ===');
console.log(`segments: ${passes.length}/${PASSES}${missing ? `  (MISSING ${missing})` : ''}`);
if (passes.length) {
  console.log(`e2e   ms: p50=${summary.e2e.p50} p95=${summary.e2e.p95} min=${summary.e2e.min} max=${summary.e2e.max}`);
  console.log(`infer ms: p50=${summary.infer.p50} p95=${summary.infer.p95} min=${summary.infer.min} max=${summary.infer.max}`);
  console.log(`overhead (e2e − infer) p50 = ${summary.overheadP50} ms  ← queueing/reconstruction, not model speed`);
}
const texts = [...new Set(passes.map((p) => p.text))];
console.log(`transcripts (${texts.length} distinct):`);
for (const t of texts) console.log(`  「${t}」`);

if (OUT) {
  const { mkdirSync, writeFileSync } = await import('fs');
  const outPath = resolve(OUT);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\nwrote ${outPath}`);
}

if (!passes.length) fail('no segments at all — check the endpoint, the key, and that the clip is audible');
// a pass that produced nothing is a result too: it means the handshake or the
// session close lost the line, which is exactly what an A/B must not hide
if (missing > 0) {
  console.error(`ASR_E2E_WARN: ${missing} of ${PASSES} passes produced no segment`);
  process.exit(2);
}
console.log('ASR_E2E_OK');
process.exit(0);
