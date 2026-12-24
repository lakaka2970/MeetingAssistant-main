/**
 * SDD contract: OpenAI-compatible chat adapter (PLAN §7.1).
 * DeepSeek / GPT / Qwen / Gemini-openai all satisfy this one interface.
 * Runs in the MAIN process only — the API key never reaches the renderer.
 */

import { buildThinkingParams, type ThinkingLevel, type ThinkingStyle } from '../../shared/thinking';
import { omitsTemperature } from '../../shared/providerCatalog';
import { fetchWithFirstByte, firstByteTimeoutFor } from '../fetchDeadline';

export interface LlmConfig {
  baseUrl: string; // e.g. https://api.deepseek.com/v1
  model: string;
  apiKey: string;
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  /** plain text, or multimodal parts (vision models, R5) */
  content: string | ChatContentPart[];
}

/**
 * True when any message carries an image part. The answer path uses this to
 * decide whether the non-streaming vision transport is justified: a text-only
 * prompt must stream from the text endpoint, or the user waits for the whole
 * completion with no first token.
 */
export function hasImageContent(messages: ChatMessage[]): boolean {
  return messages.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
  );
}

export interface ChatStreamCallbacks {
  onDelta(text: string): void;
  /** streamed reasoning_content from thinking models; separate so the answer
   * text never mixes with it */
  onReasoning?(text: string): void;
}

/** provider-specific thinking control, already resolved to style + level */
export interface ChatThinkingOption {
  style: ThinkingStyle;
  level: ThinkingLevel;
}

export interface ChatStreamOpts {
  temperature?: number;
  thinking?: ChatThinkingOption;
  /** hard output backstop; the style ladder's char budget is the soft guide */
  maxTokens?: number;
  /**
   * Max ms before the first MODEL token (content or reasoning). Defaults to
   * 12s for non-loopback endpoints and null for loopback (cold model load).
   */
  firstTokenTimeoutMs?: number | null;
  /**
   * Max ms between model tokens once tokens started flowing. Keep-alive SSE
   * comments do NOT reset this timer — a proxy can stay alive while the model
   * is stuck. Default 15s non-loopback, null on loopback.
   */
  idleTimeoutMs?: number | null;
}

export interface ChatResult {
  text: string;
  /** DeepSeek streams usage (incl. cache counters) in the final SSE chunk */
  usage?: ChatUsage;
  /** provider finish_reason ('stop', 'length', …) or 'stream_closed' / 'timeout' / 'transport_error' */
  finishReason?: string;
  /** true when the text stopped early and should not be fed back as a clean exemplar */
  partial?: boolean;
  /** user-readable explanation when partial */
  warning?: string;
}

/** Default model-token deadlines for non-loopback endpoints. */
export const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 12_000;
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 15_000;

/**
 * Structured stream failure so router/failover and callers can route on a
 * stable `code` (DSH-style failure codes) rather than regex-matching prose.
 */
export class LlmStreamError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'EMPTY_RESPONSE'
      | 'MAX_TOKENS_EXHAUSTED'
      | 'CONTENT_REFUSED'
      | 'STREAM_CLOSED'
      | 'FIRST_TOKEN_TIMEOUT'
      | 'STREAM_IDLE',
    readonly partialText = '',
  ) {
    super(message);
    this.name = 'LlmStreamError';
  }
}

/** HTTP rejection carrying status and Retry-After so cooldowns can classify it. */
export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    body: string,
    readonly retryAfterMs?: number,
  ) {
    super(`LLM HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = 'LlmHttpError';
  }
}

/** Parse an HTTP Retry-After value (delta seconds or HTTP-date) to positive ms. */
export function retryAfterMsFromHeader(raw: string | null | undefined, now = Date.now()): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  const ms = /^\d+(?:\.\d+)?$/.test(s) ? Number(s) * 1000 : Date.parse(s) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

function httpErrorFromResponse(res: Response, body: string): LlmHttpError {
  return new LlmHttpError(res.status, body, retryAfterMsFromHeader(res.headers?.get?.('retry-after')));
}

/**
 * Incremental SSE parser (pure logic, unit-tested): feed raw chunks, get
 * complete `data:` payloads. Handles payloads split across chunks, CRLF,
 * multiple events per chunk, and the [DONE] sentinel.
 */
export class SseParser {
  private buf = '';
  done = false;

  push(chunk: string): string[] {
    if (this.done) return [];
    this.buf += chunk;
    const out: string[] = [];
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).replace(/\r$/, '').trimEnd();
      this.buf = this.buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') {
        this.done = true;
        return out;
      }
      if (payload) out.push(payload);
    }
    return out;
  }
}

/** Extract the streamed content delta from one OpenAI-compatible SSE payload. */
export function extractDelta(payload: string): string {
  try {
    const j = JSON.parse(payload);
    return j?.choices?.[0]?.delta?.content ?? j?.choices?.[0]?.message?.content ?? '';
  } catch {
    return '';
  }
}

/** Extract the streamed reasoning_content delta (thinking models). */
export function extractReasoningDelta(payload: string): string {
  try {
    const j = JSON.parse(payload);
    return j?.choices?.[0]?.delta?.reasoning_content ?? '';
  } catch {
    return '';
  }
}

/** Extract choices[0].finish_reason from an SSE payload or non-stream body. */
export function extractFinishReason(payload: string): string | undefined {
  try {
    const j = JSON.parse(payload);
    const r = j?.choices?.[0]?.finish_reason;
    return typeof r === 'string' && r ? r : undefined;
  } catch {
    return undefined;
  }
}

/** Extract the full message content from a non-streamed OpenAI-compatible reply. */
export function extractMessageText(jsonBody: string): string {
  try {
    const j = JSON.parse(jsonBody);
    return j?.choices?.[0]?.message?.content ?? '';
  } catch {
    return '';
  }
}

/**
 * Normalize a proxy string ('127.0.0.1:7897' or 'http://127.0.0.1:7897') into
 * Electron setProxy proxyRules covering both schemes. Empty -> '' (direct).
 */
export function toProxyRules(proxy: string | undefined): string {
  const p = (proxy ?? '').trim().replace(/^\w+:\/\//, '').replace(/\/+$/, '');
  if (!p) return '';
  return `http=${p};https=${p}`;
}

/** token accounting of a non-streamed reply (DeepSeek adds cache counters) */
export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** DeepSeek prefix-cache counters — the prewarm acceptance signal */
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
}

/**
 * One-shot NON-streaming chat completion, returning text + usage. Used off
 * the critical path: prefix-cache prewarm (max_tokens=1) and memo updates.
 */
export async function chatOnce(
  config: LlmConfig,
  messages: ChatMessage[],
  opts?: { maxTokens?: number; temperature?: number; signal?: AbortSignal; thinking?: ChatThinkingOption },
): Promise<{ text: string; usage?: ChatUsage }> {
  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const res = await fetchWithFirstByte(
    (signal) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: false,
          ...(omitsTemperature(config.baseUrl) ? {} : { temperature: opts?.temperature ?? 0.5 }),
          ...(opts?.maxTokens ? { max_tokens: opts.maxTokens } : {}),
          ...(opts?.thinking ? buildThinkingParams(opts.thinking.style, opts.thinking.level) : {}),
        }),
        signal,
      }),
    { ms: firstByteTimeoutFor(config.baseUrl), signal: opts?.signal },
  );
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw httpErrorFromResponse(res, body);
  }
  const j = (await res.json()) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: ChatUsage;
  };
  return {
    text: j?.choices?.[0]?.message?.content ?? '',
    usage: j?.usage,
    ...(j?.choices?.[0]?.finish_reason ? { finishReason: j.choices[0].finish_reason } : {}),
  };
}

/**
 * Streaming chat completion. Resolves with the full text; deltas arrive via
 * callbacks. Abort via the signal.
 */
function abortErrorFrom(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const err = new Error(reason instanceof Error ? reason.message : 'aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Settle a reader.read() demand even when undici ignores the abort signal on an
 * in-flight body read (the exact failure DSH's idleWatchdog guards against).
 * Takes an ABSOLUTE deadline so SSE keep-alive chunks (which resolve read()
 * every few seconds without advancing the model) cannot slide the deadline
 * forward forever — only model tokens advance `deadlineAt`.
 */
type ReaderReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>;

class ReadTimeoutMarker {
  constructor(readonly kind: 'first-token' | 'idle') {}
}

async function readWithDeadline(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deadlineAt: number | null,
  kind: 'first-token' | 'idle',
  signal: AbortSignal,
): Promise<ReaderReadResult> {
  signal.throwIfAborted();
  if (deadlineAt === null) return await reader.read();
  const ms = deadlineAt - Date.now();
  if (ms <= 0) throw new ReadTimeoutMarker(kind);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timerP = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new ReadTimeoutMarker(kind));
    }, ms);
    timer?.unref?.();
  });
  let onAbort: (() => void) | undefined;
  const abortP = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason ?? abortErrorFrom());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([reader.read(), timerP, abortP]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export async function chatStream(
  config: LlmConfig,
  messages: ChatMessage[],
  callbacks: ChatStreamCallbacks,
  signal?: AbortSignal,
  opts?: ChatStreamOpts,
): Promise<ChatResult> {
  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  // Separate internal controller so stream timeouts abort the socket while a
  // caller cancellation still arrives via `signal` (we test `signal.aborted`
  // to tell the two apart — never misclassify a timeout as a user cancel).
  const streamAc = new AbortController();
  const fetchSignal = signal ? AbortSignal.any([signal, streamAc.signal]) : streamAc.signal;
  const nonLoopback = firstByteTimeoutFor(config.baseUrl) !== null;
  const firstTokenMs =
    opts?.firstTokenTimeoutMs !== undefined
      ? opts.firstTokenTimeoutMs
      : nonLoopback
        ? DEFAULT_FIRST_TOKEN_TIMEOUT_MS
        : null;
  const idleMs =
    opts?.idleTimeoutMs !== undefined
      ? opts.idleTimeoutMs
      : nonLoopback
        ? DEFAULT_STREAM_IDLE_TIMEOUT_MS
        : null;

  const res = await fetchWithFirstByte(
    (s) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: true,
          ...(omitsTemperature(config.baseUrl) ? {} : { temperature: opts?.temperature ?? 0.5 }),
          ...(opts?.maxTokens ? { max_tokens: opts.maxTokens } : {}),
          ...(opts?.thinking
            ? buildThinkingParams(opts.thinking.style, opts.thinking.level)
            : {}),
        }),
        signal: s,
      }),
    { ms: firstByteTimeoutFor(config.baseUrl), signal: fetchSignal },
  );

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw httpErrorFromResponse(res, body);
  }
  if (!res.body) throw new Error('LLM response has no body');

  const parser = new SseParser();
  const decoder = new TextDecoder();
  let full = '';
  let usage: ChatUsage | undefined;
  let finishReason: string | undefined;
  let sawModelToken = false;
  const reader = res.body.getReader();
  // Model-token activity clock: starts when body streaming begins, advances
  // ONLY on reasoning/content deltas (never on keep-alive comments or role chunks).
  let modelDeadlineAt: number | null =
    (sawModelToken ? idleMs : firstTokenMs) === null
      ? null
      : Date.now() + (firstTokenMs ?? 0);

  const finishPartial = (
    reason: string,
    warning: string,
  ): ChatResult => ({
    text: full,
    usage,
    finishReason: reason,
    partial: true,
    warning,
  });

  try {
    for (;;) {
      let step: ReaderReadResult;
      try {
        step = await readWithDeadline(
          reader,
          modelDeadlineAt,
          sawModelToken ? 'idle' : 'first-token',
          fetchSignal,
        );
      } catch (e) {
        // User-initiated abort always propagates as AbortError, never swallowed
        // into a partial "done" result.
        if (signal?.aborted) throw abortErrorFrom(signal.reason);
        if (e instanceof ReadTimeoutMarker) {
          streamAc.abort(new Error(e.kind));
          void reader.cancel().catch(() => {});
          if (full.trim()) {
            return e.kind === 'first-token'
              ? finishPartial('timeout', '首字等待超时，已保留已输出片段')
              : finishPartial('timeout', `模型输出停顿超过 ${Math.round((idleMs ?? 0) / 1000)}s，已保留前文`);
          }
          throw new LlmStreamError(
            e.kind === 'first-token'
              ? `模型首 token 超时（${firstTokenMs}ms）`
              : `模型输出停顿超时（${idleMs}ms）`,
            e.kind === 'first-token' ? 'FIRST_TOKEN_TIMEOUT' : 'STREAM_IDLE',
          );
        }
        // Transport failure mid-body: if tokens are already on screen, preserve
        // them as partial rather than throwing an error card that hides them.
        if (full.trim()) {
          return finishPartial('transport_error', '连接提前中断，以下为已输出内容');
        }
        throw e;
      }
      const { done, value } = step;
      if (done) break;
      for (const payload of parser.push(decoder.decode(value, { stream: true }))) {
        const reasoning = extractReasoningDelta(payload);
        if (reasoning) {
          sawModelToken = true;
          modelDeadlineAt = idleMs === null ? null : Date.now() + idleMs;
          callbacks.onReasoning?.(reasoning);
        }
        const delta = extractDelta(payload);
        if (delta) {
          sawModelToken = true;
          modelDeadlineAt = idleMs === null ? null : Date.now() + idleMs;
          full += delta;
          if (signal?.aborted) throw abortErrorFrom(signal.reason);
          callbacks.onDelta(delta);
        }
        const fr = extractFinishReason(payload);
        if (fr) finishReason = fr;
        const u = extractUsage(payload);
        if (u) usage = u;
      }
      if (parser.done) break;
    }
  } catch (e) {
    if (signal?.aborted) throw abortErrorFrom(signal.reason);
    if (full.trim()) {
      return finishPartial('transport_error', '连接中断，以下为已输出内容');
    }
    throw e;
  }

  // Closure accounting (DSH translate.ts semantics): `[DONE]` OR an explicit
  // finish_reason settles the stream; EOF with neither is a premature close.
  const settled = parser.done || finishReason !== undefined;
  if (!settled) {
    if (full.trim()) return finishPartial('stream_closed', '流式连接提前结束，末尾可能不完整');
    throw new LlmStreamError('流式连接在未收到结束标记时关闭', 'STREAM_CLOSED');
  }
  if (finishReason === 'content_filter') {
    if (full.trim()) return finishPartial('content_filter', '输出被服务商安全策略截断');
    throw new LlmStreamError('内容被服务商安全策略拒绝（content_filter）', 'CONTENT_REFUSED');
  }
  if (!full.trim()) {
    if (finishReason === 'length') {
      throw new LlmStreamError(
        '输出 token 上限被思考过程耗尽，未产生正文（可调大长度档位或降低思考强度）',
        'MAX_TOKENS_EXHAUSTED',
      );
    }
    throw new LlmStreamError('模型返回了空内容（EMPTY_RESPONSE）', 'EMPTY_RESPONSE');
  }
  if (finishReason === 'length') {
    return {
      text: full,
      usage,
      finishReason,
      partial: true,
      warning: '已达单次输出长度上限，末尾可能被截断',
    };
  }
  return { text: full, usage, ...(finishReason ? { finishReason } : {}) };
}

/** Pull the usage object from an SSE payload if present (DeepSeek final chunk). */
export function extractUsage(payload: string): ChatUsage | undefined {
  try {
    const j = JSON.parse(payload);
    return j?.usage ?? undefined;
  } catch {
    return undefined;
  }
}
