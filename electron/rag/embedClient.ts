/**
 * Main-process client for the embedding worker (utilityProcess). Promise-based
 * request/response over postMessage, with lazy spawn, serialised embed calls,
 * crash recovery and progress forwarding for the first-run model download.
 */
import { utilityProcess } from 'electron';
import { join } from 'path';
import type { EmbedWorkerIn, EmbedWorkerOut } from './embedWorker';
import { getEmbeddingModel, vectorFromB64 } from './embedding';

export interface EmbedClientEvents {
  onState?(state: EmbedClientState): void;
  onDownloadProgress?(p: { file?: string; pct?: number }): void;
}

export type EmbedClientState = 'idle' | 'loading' | 'ready' | 'error';

/**
 * How long the worker may stay completely silent after `init` before the client
 * gives up: long enough for a cold ONNX session on a slow CPU, short enough
 * that a stuck knowledge base reports itself instead of spinning at `loading`.
 */
export const INIT_SILENCE_TIMEOUT_MS = 90_000;

export interface EmbedReadyInfo {
  modelKey: string;
  dim: number;
  source: 'local' | 'download';
  loadMs: number;
}

export type EmbedPriority = 'interactive' | 'background';

interface Pending {
  resolve: (vectors: Float32Array[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  item?: QueueItem;
}

interface QueueItem {
  texts: string[];
  timeoutMs: number;
  priority: EmbedPriority;
  resolve: (vectors: Float32Array[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  reqId?: number;
  started: boolean;
  finished: boolean;
}

export class EmbedClient {
  private child: Electron.UtilityProcess | null = null;
  private pending = new Map<number, Pending>();
  private reqSeq = 1;
  /** Two priority lanes sharing ONE worker slot so interactive queries never
   * wait behind a long ingest/reindex backlog (DSH lane-separation principle). */
  private interactiveQueue: QueueItem[] = [];
  private backgroundQueue: QueueItem[] = [];
  private activeCount = 0;
  private readonly maxConcurrent = 1;
  private inflightOne = new Map<string, Promise<Float32Array>>();
  private initPromise: Promise<EmbedReadyInfo> | null = null;
  private initKey = '';
  /**
   * Watchdog for a worker that starts but never answers. Without it an ONNX
   * session that stalls in the utilityProcess (seen on Windows: the child gets
   * `init`, then emits nothing at all) leaves the knowledge base stuck at
   * `loading` forever — silently, with no way for the UI or the answer path to
   * know the retrieval layer is dead. Reset on every download-progress event so
   * a slow first fetch of a 600 MB model is never cut off; only true silence
   * fails.
   */
  private initWatchdog: ReturnType<typeof setTimeout> | null = null;
  /**
   * Reject hook for the init currently in flight. A model switch disposes the
   * old worker and forks a new one; without this the superseded ensure()
   * promise would settle (or never settle) through whoever disposes, not the
   * exit event of a process that no longer owns the client.
   */
  private rejectInit: ((e: Error) => void) | null = null;

  state: EmbedClientState = 'idle';
  ready: EmbedReadyInfo | null = null;
  lastError = '';

  constructor(private readonly events: EmbedClientEvents = {}) {}

  private setState(s: EmbedClientState): void {
    if (s !== 'loading') this.clearWatchdog();
    if (this.state === s) return;
    this.state = s;
    this.events.onState?.(s);
  }

  private clearWatchdog(): void {
    if (this.initWatchdog) clearTimeout(this.initWatchdog);
    this.initWatchdog = null;
  }

  private armWatchdog(child: Electron.UtilityProcess, reject: (e: Error) => void): void {
    this.clearWatchdog();
    this.initWatchdog = setTimeout(() => {
      this.initWatchdog = null;
      const err = new Error(
        `embed worker silent for ${INIT_SILENCE_TIMEOUT_MS / 1000}s (model load or download stalled)`,
      );
      this.lastError = err.message;
      this.setState('error');
      this.failAll(err);
      this.initPromise = null;
      this.rejectInit = null;
      if (this.child === child) this.child = null;
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      reject(err);
    }, INIT_SILENCE_TIMEOUT_MS);
  }

  /**
   * Ensure the worker is up for `modelKey`. Restarting with a different model
   * is supported but the caller must re-index (dimension change).
   */
  ensure(opts: { modelKey: string; modelsDir: string; remoteHost?: string }): Promise<EmbedReadyInfo> {
    if (this.initPromise && this.child && this.initKey === opts.modelKey) return this.initPromise;
    if (this.child) {
      // Stale or half-dead worker from a previous failed load: retire it before
      // forking a replacement so it cannot linger or answer late messages.
      const stale = this.child;
      this.child = null;
      try {
        stale.kill();
      } catch {
        /* already gone */
      }
    }
    this.initPromise = null;
    this.initKey = opts.modelKey;
    this.setState('loading');
    this.initPromise = new Promise<EmbedReadyInfo>((resolve, reject) => {
      const child = utilityProcess.fork(join(__dirname, 'embedWorker.js'), [], {
        serviceName: 'MeetingAssistant Embeddings',
        stdio: 'pipe',
      });
      this.child = child;
      this.rejectInit = reject;
      child.stdout?.on('data', (d: Buffer) => process.stdout.write(d));
      child.stderr?.on('data', (d: Buffer) => process.stderr.write(d));
      const t0 = Date.now();
      child.on('message', (msg: EmbedWorkerOut) =>
        this.onMessage(msg, resolve, reject, t0, child),
      );
      child.on('exit', (code) => {
        // a worker that was already replaced (model switch → dispose → fork)
        // must not sabotage the one now in charge
        if (this.child !== child) return;
        this.child = null;
        this.clearWatchdog();
        const err = new Error(
          code === 0 ? 'embed worker exited with code 0' : `embed worker exited with code ${code}`,
        );
        this.failAll(err);
        // Crucial: a worker that crashes AFTER becoming ready used to leave
        // `initPromise` and `state === 'ready'` set, so ensure() returned a
        // dead promise forever. Always reset so the next ensure() re-forks.
        this.initPromise = null;
        this.ready = null;
        this.lastError = err.message;
        this.setState('error');
        this.rejectInit?.(err);
        this.rejectInit = null;
      });
      this.post({ type: 'init', modelKey: opts.modelKey, modelsDir: opts.modelsDir, remoteHost: opts.remoteHost });
      this.armWatchdog(child, reject);
    });
    return this.initPromise;
  }

  private onMessage(
    msg: EmbedWorkerOut,
    resolveReady: (v: EmbedReadyInfo) => void,
    rejectReady: (e: Error) => void,
    t0: number,
    child: Electron.UtilityProcess,
  ): void {
    // late messages from a superseded worker are not for this client anymore
    if (this.child !== child) return;
    switch (msg.type) {
      case 'ready': {
        this.ready = { modelKey: msg.modelKey, dim: msg.dim, source: msg.source, loadMs: Date.now() - t0 };
        this.lastError = '';
        this.rejectInit = null;
        this.setState('ready');
        resolveReady(this.ready);
        break;
      }
      case 'embedResult': {
        const p = this.pending.get(msg.reqId);
        if (p) {
          this.pending.delete(msg.reqId);
          if (p.item) {
            this.settleItem(p.item, msg.vectors.map(vectorFromB64));
          } else {
            clearTimeout(p.timer);
            p.resolve(msg.vectors.map(vectorFromB64));
          }
        }
        break;
      }
      case 'error': {
        const err = new Error(msg.message);
        if (msg.reqId !== undefined) {
          const p = this.pending.get(msg.reqId);
          if (p) {
            this.pending.delete(msg.reqId);
            if (p.item) {
              this.settleItemError(p.item, err);
            } else {
              clearTimeout(p.timer);
              p.reject(err);
            }
          }
        } else {
          // init failure: mark broken so a later ensure() forks a clean worker
          this.lastError = msg.message;
          this.setState('error');
          this.rejectInit = null;
          this.initPromise = null;
          rejectReady(err);
        }
        break;
      }
      case 'progress':
        // bytes moving = the worker is alive; restart the silence window
        this.armWatchdog(child, rejectReady);
        this.events.onDownloadProgress?.({ file: msg.file, pct: msg.pct });
        break;
    }
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      if (p.item) p.item.finished = true;
      p.reject(err);
    }
    this.pending.clear();
    for (const item of [...this.interactiveQueue, ...this.backgroundQueue]) {
      if (item.finished) continue;
      item.finished = true;
      clearTimeout(item.timer);
      item.reject(err);
    }
    this.interactiveQueue = [];
    this.backgroundQueue = [];
    this.activeCount = 0;
  }

  private post(msg: EmbedWorkerIn): void {
    this.child?.postMessage(msg);
  }

  /**
   * Embed a batch through the two-lane scheduler. `background` (ingest, seed,
   * reindex) yields to `interactive` (live question lookup). The timeout clock
   * starts at ENQUEUE time, so an item stuck behind a slow backlog times out
   * and leaves the queue instead of hanging forever.
   */
  embed(
    texts: string[],
    timeoutMs = 60_000,
    priority: EmbedPriority = 'background',
  ): Promise<Float32Array[]> {
    if (!texts.length) return Promise.resolve([]);
    if (!this.child || this.state !== 'ready') {
      return Promise.reject(new Error('embed worker not ready'));
    }
    return new Promise<Float32Array[]>((resolve, reject) => {
      const item: QueueItem = {
        texts,
        timeoutMs,
        priority,
        resolve,
        reject,
        started: false,
        finished: false,
        timer: setTimeout(() => {
          if (item.finished) return;
          const err = new Error(`embed timed out after ${timeoutMs}ms (priority=${priority}, started=${item.started})`);
          if (!item.started) {
            this.removeFromQueues(item);
            this.settleItemError(item, err);
          } else {
            if (item.reqId !== undefined) this.pending.delete(item.reqId);
            this.settleItemError(item, err);
          }
        }, timeoutMs),
      };
      item.timer.unref?.();
      if (priority === 'interactive') this.interactiveQueue.push(item);
      else this.backgroundQueue.push(item);
      this.pump();
    });
  }

  private removeFromQueues(target: QueueItem): void {
    const filter = (q: QueueItem[]) => q.filter((x) => x !== target);
    if (target.priority === 'interactive') this.interactiveQueue = filter(this.interactiveQueue);
    else this.backgroundQueue = filter(this.backgroundQueue);
  }

  private settleItem(item: QueueItem, vectors: Float32Array[]): void {
    if (item.finished) return;
    item.finished = true;
    clearTimeout(item.timer);
    item.resolve(vectors);
    this.finishSlot(item);
  }

  private settleItemError(item: QueueItem, err: Error): void {
    if (item.finished) return;
    item.finished = true;
    clearTimeout(item.timer);
    item.reject(err);
    this.finishSlot(item);
  }

  private finishSlot(item: QueueItem): void {
    if (item.started) {
      item.started = false;
      this.activeCount = Math.max(0, this.activeCount - 1);
    }
    this.pump();
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrent && this.child && this.state === 'ready') {
      const item = this.interactiveQueue.shift() ?? this.backgroundQueue.shift();
      if (!item) return;
      if (item.finished) continue;
      const reqId = this.reqSeq++;
      item.reqId = reqId;
      item.started = true;
      this.activeCount++;
      this.pending.set(reqId, {
        resolve: item.resolve,
        reject: item.reject,
        timer: item.timer,
        item,
      });
      this.post({ type: 'embed', reqId, texts: item.texts });
    }
  }

  async embedOne(
    text: string,
    timeoutMs = 60_000,
    priority: EmbedPriority = 'interactive',
  ): Promise<Float32Array> {
    // Single-flight: identical concurrent queries share one worker call.
    const existing = this.inflightOne.get(text);
    if (existing) return existing;
    const p = this.embed([text], timeoutMs, priority)
      .then(([v]) => v)
      .finally(() => {
        if (this.inflightOne.get(text) === p) this.inflightOne.delete(text);
      });
    this.inflightOne.set(text, p);
    return p;
  }

  get dim(): number {
    return this.ready?.dim ?? getEmbeddingModel(this.initKey).dim;
  }

  async dispose(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.initPromise = null;
    this.initKey = '';
    this.ready = null;
    this.setState('idle');
    if (!child) return;
    this.failAll(new Error('embed worker disposed'));
    // the replaced child's exit handler now early-returns, so whoever waits on
    // this init must be released here instead
    this.rejectInit?.(new Error('embed worker disposed'));
    this.rejectInit = null;
    child.postMessage({ type: 'shutdown' } satisfies EmbedWorkerIn);
    const timeout = new Promise<void>((res) => setTimeout(res, 1500));
    const exited = new Promise<void>((res) => child.once('exit', () => res()));
    await Promise.race([exited, timeout]);
    child.kill();
  }
}
