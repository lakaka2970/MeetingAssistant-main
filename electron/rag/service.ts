/**
 * RAG service: one object owning the L1/L2/L3 knowledge stack for the main
 * process (upgrade P0) —
 *   L1  reference files (resume / JD / knowledge.md)   → VectorStore chunks
 *   L2  custom notes (CustomNotesManager, notes.md)    → stable-prefix slot
 *   L3  semantic recall (VectorStore + local embedder) → fast-context block
 *
 * Fully lazy: nothing spawns until the first ingest/search while
 * `rag.enabled` is true, so the worker/index cost is zero when unused.
 * Persistence is a single debounced JSON file under userData/rag/.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { EmbedClient } from './embedClient';
import { getEmbeddingModel } from './embedding';
import { RagIngestor, type IngestResult } from './ingest';
import {
  DeferredWriter,
  VectorStore,
  type RagHit,
  type RagIndexFile,
  type RagRecord,
  type RagSource,
} from './vector-store';
import { CustomNotesManager, MAX_NOTES_CHARS } from '../knowledge/customNotes';
import { parseQaRecord } from '../../shared/qaPairs';
import { QA_DIRECT_MIN_COSINE, findLexicalQaCandidates, selectQaHits, type QaHitView, type QaSearchHit } from './qaSelect';
import { KbRetrieval } from './kbRetrieval';
import { SUMMARIES_PER_RETRIEVAL, belongsToDoc, isSummaryRecord } from './summaries';
import { planRagTier, questionOverlap, type TierPlan } from '../../shared/ragTiers';
import { LexicalIndex } from '../../shared/lexicalIndex';

export { QA_DIRECT_MIN_COSINE, QA_DIRECT_MIN_LEXICAL } from './qaSelect';

export interface RagSettingsView {
  enabled: boolean;
  model: string;
  topK: number;
  minScore: number;
  remoteHost: string;
  /** path to a pre-chunked knowledge base index, '' = none bound */
  kbIndex?: string;
  /** KB-1: size and word the recall block by confidence; false = old behaviour */
  tieredInjection?: boolean;
}

export interface RagServiceDeps {
  /** userData dir — notes.md and rag/index.json live under it */
  userDataDir: string;
  /** shared model cache dir (same layout as the ASR whisper cache) */
  modelsDir: string;
  /** live settings view */
  getSettings(): RagSettingsView;
  /** forward status changes to the renderer */
  onStatusChange?(): void;
}

export interface RetrieveResult {
  hits: {
    text: string;
    source: string;
    ref?: string;
    score: number;
    /** dense cosine of this hit, before any rank fusion (KB-1 tiering input) */
    cosine?: number;
  }[];
  /**
   * KB-1: how much of `hits` may enter the prompt and how strongly it may be
   * worded. Decided HERE because the raw cosine only exists here — after RRF
   * the score is a fusion rank and cannot be thresholded against a cosine.
   */
  tier: TierPlan;
  /** claimed-fact hits (upgrade P3) — feed the consistency hint */
  facts: { text: string; score: number }[];
  /**
   * Prepared-answer direct hits, best first. These are NOT context for the
   * model to paraphrase: the UI shows the stored answer verbatim and the LLM
   * only enriches around it, which is why the gate is much stricter than `hits`
   * (the selection itself lives in ./qaSelect, where it is unit-tested).
   */
  qa: QaHitView[];
  /**
   * Retrieved material that carries an unresolved-terms marker (⚠ / 口径冲突 /
   * 待核). The prompt must then list the competing figures with their sources
   * instead of reading one of them out as fact — a confidently wrong number is
   * the one failure an interview copilot cannot afford.
   */
  conflicts: string[];
  ms: number;
}

/**
 * One retrieved block, from either channel. `ref` is optional because vector
 * records carry it optionally; the knowledge-base channel always has one.
 *
 * `kind` is internal on purpose: it exists so {@link applySummaryQuota} can cap
 * section summaries before the result leaves the service, without the renderer
 * having to learn about a record type it must not treat differently.
 */
export interface MergedHitView {
  text: string;
  source: string;
  ref?: string;
  score: number;
  kind?: 'summary';
  /** dense cosine before fusion; absent on knowledge-base (lexical-only) hits */
  cosine?: number;
}

/** vector-store hit → view, rounding the score the way the wire format expects */
export function toHitView(h: RagHit): MergedHitView {
  const view: MergedHitView = {
    text: h.record.text,
    source: h.record.source,
    ref: h.record.ref,
    score: Number(h.score.toFixed(4)),
    // kept raw (not rounded): it is compared against the tier thresholds, and
    // rounding first would let 0.5499 cross a 0.55 bar
    cosine: h.score,
  };
  if (isSummaryRecord(h.record)) view.kind = 'summary';
  return view;
}

/**
 * Keep at most `max` section-summary hits, best-ranked first. A summary scores
 * well on a broad question and there are up to 40 of them per document, so
 * uncapped they would fill the context block with one line per section and push
 * out the actual passages.
 */
export function applySummaryQuota<T extends { kind?: string }>(
  hits: T[],
  max = SUMMARIES_PER_RETRIEVAL,
): T[] {
  let seen = 0;
  return hits.filter((h) => {
    if (h.kind !== 'summary') return true;
    seen += 1;
    return seen <= max;
  });
}

/**
 * Reciprocal-rank fusion. Lexical coverage scores (0..1) and cosine
 * similarities are not on the same scale, so only their ranking positions may
 * be compared — the same reason the knowledge base's own retriever uses RRF.
 * Exported so the merge order is unit-testable without an embedder or a store.
 */
export function rrfMerge<T>(
  lists: { items: T[]; key: (t: T) => string }[],
  limit: number,
  k = 60,
): T[] {
  const score = new Map<string, { item: T; total: number }>();
  for (const { items, key } of lists) {
    items.forEach((item, i) => {
      const id = key(item);
      const prev = score.get(id);
      const add = 1 / (k + i + 1);
      if (prev) prev.total += add;
      else score.set(id, { item, total: add });
    });
  }
  return [...score.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, limit)
    .map((v) => v.item);
}

/**
 * How far past the requested count to merge before trimming. The quota below
 * removes hits rather than replacing them, so it needs candidates to swap in.
 */
const MERGE_OVERFETCH = 3;

/**
 * The retrieval merge: fuse the channels, cap the section summaries, then trim.
 *
 * Order matters. Applying the quota to a list already trimmed to `limit` can
 * return fewer than `limit` hits while passages that would have filled the
 * block sat unexamined one rank lower — summaries outrank their own source
 * text on a broad question, and there are up to 40 of them per document.
 */
export function mergeRetrieved<T extends { kind?: string }>(
  lists: { items: T[]; key: (t: T) => string }[],
  limit: number,
): T[] {
  const wide = limit * MERGE_OVERFETCH;
  return applySummaryQuota(rrfMerge(lists, wide)).slice(0, limit);
}

const INDEX_DIR = 'rag';
const INDEX_FILE = 'index.json';
const NOTES_FILE = 'notes.md';
/** index writes are coalesced across a burst of ingest calls */
const INDEX_SAVE_DEBOUNCE_MS = 400;
/** minimum question length worth a retrieval round-trip */
export const MIN_QUERY_CHARS = 6;

/**
 * tmp + rename, so a save that dies halfway cannot destroy the file it was
 * replacing: the index is one multi-megabyte JSON, and its load path starts
 * from empty on a parse failure. Same shape as the sessions-file save.
 * Throws on failure — the caller decides what the user is told.
 */
export function writeIndexFileAtomic(filePath: string, json: string): void {
  const tmp = `${filePath}.tmp`;
  try {
    writeFileSync(tmp, json, 'utf8');
    renameSync(tmp, filePath);
  } catch (e) {
    rmSync(tmp, { force: true }); // a half-written tmp must not outlive the incident
    throw e;
  }
}

export class RagService {
  private embedder: EmbedClient;
  private store: VectorStore | null = null;
  /** lexical index over vector-store records for cold-start fallback (no model needed) */
  private storeLex: {
    store: VectorStore;
    rev: number;
    promise: Promise<LexicalIndex<{ id: string; stem: string; extra: string; rec: RagRecord }>>;
  } | null = null;
  private ingestor: RagIngestor | null = null;
  private notesManager: CustomNotesManager;
  private storeLoaded = false;
  /** coalesces index mutations into one serialize+write per quiet window */
  private readonly writer: DeferredWriter;
  private lastDownloadPct: number | null = null;
  /** last index-persist failure; '' while the file on disk is current */
  private persistError = '';
  /** pre-chunked knowledge base, retrieved lexically (no model needed) */
  private readonly kb = new KbRetrieval();
  private kbPathLoaded: string | null = null;

  constructor(private readonly deps: RagServiceDeps) {
    this.embedder = new EmbedClient({
      onState: () => this.deps.onStatusChange?.(),
      onDownloadProgress: (p) => {
        if (typeof p.pct === 'number') this.lastDownloadPct = Math.round(p.pct);
      },
    });
    const notesPath = join(this.deps.userDataDir, NOTES_FILE);
    let initial = '';
    try {
      if (existsSync(notesPath)) initial = readFileSync(notesPath, 'utf8');
    } catch {
      initial = '';
    }
    this.notesManager = new CustomNotesManager(initial.slice(0, MAX_NOTES_CHARS), (content) => {
      try {
        writeFileSync(notesPath, content, 'utf8');
      } catch (e) {
        console.warn('[rag] notes persist failed:', (e as Error).message);
      }
    });
    // the store is created lazily (and replaced by reindex), so the writer
    // reads through `this.store` at flush time — a request only ever arrives
    // from a store that exists
    this.writer = new DeferredWriter(
      (f) => this.writeIndexFile(f),
      () => this.store!.serialize(),
      INDEX_SAVE_DEBOUNCE_MS,
      undefined, // real timers; the writer's retry policy is what matters here
      (msg) => {
        this.persistError = msg;
        this.deps.onStatusChange?.(); // the knowledge tab shows status.lastError
      },
    );
  }

  // ---- notes (L2) ----

  get notes(): CustomNotesManager {
    return this.notesManager;
  }

  // ---- index plumbing ----

  private get indexPath(): string {
    return join(this.deps.userDataDir, INDEX_DIR, INDEX_FILE);
  }

  private ensureStore(): VectorStore {
    if (this.store) return this.store;
    const modelKey = getEmbeddingModel(this.deps.getSettings().model).key;
    let file: RagIndexFile | null = null;
    try {
      if (existsSync(this.indexPath)) {
        const parsed = JSON.parse(readFileSync(this.indexPath, 'utf8')) as RagIndexFile;
        if (parsed?.version === 1 && parsed.modelKey === modelKey) file = parsed;
        else if (parsed && parsed.modelKey !== modelKey) {
          console.warn(`[rag] index model ${parsed.modelKey} != ${modelKey}; reindex required`);
          // keep the texts, drop the (dimension-mismatched) vectors
          parsed.vectors = {};
          file = parsed;
        }
      }
    } catch (e) {
      console.warn('[rag] index load failed, starting empty:', (e as Error).message);
      file = null;
    }
    this.storeLoaded = true;
    const onDirty = (): void => this.writer.request();
    this.store = file ? VectorStore.fromFile(file, onDirty) : new VectorStore(modelKey, onDirty);
    this.ingestor = new RagIngestor(this.store, this.embedder);
    return this.store;
  }

  private writeIndexFile(file: RagIndexFile): void {
    mkdirSync(join(this.deps.userDataDir, INDEX_DIR), { recursive: true });
    writeIndexFileAtomic(this.indexPath, JSON.stringify(file));
    // a clean write closes the incident the settings row has been showing
    if (this.persistError) {
      this.persistError = '';
      this.deps.onStatusChange?.();
    }
  }

  /**
   * Get the index onto disk now. Called after a bulk operation (a directory
   * import, a reindex, shutdown) so the last write of a batch is not left
   * sitting in the debounce window.
   */
  flushPersist(): void {
    this.writer.flush();
  }

  /** spawn the embed worker (no-op when ready); false = RAG unusable right now */
  async ensureReady(): Promise<boolean> {
    if (!this.deps.getSettings().enabled) return false;
    // Kick off lexical warm-up in parallel with the slow (10–20 s) embedder
    // load so even the very first question during model warm-up hits lexical
    // data rather than an empty knowledge base. Never let a parse error reject
    // ensureReady (that belongs to the vector path below).
    const timer = setImmediate(() => {
      void this.ensureStoreLexIndex().catch(() => undefined);
    });
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();
    const s = this.deps.getSettings();
    try {
      await this.embedder.ensure({
        modelKey: s.model,
        modelsDir: this.deps.modelsDir,
        remoteHost: s.remoteHost,
      });
      this.ensureStore();
      return true;
    } catch (e) {
      console.warn('[rag] embed worker unavailable:', (e as Error).message);
      return false;
    }
  }

  // ---- ingest (L1/L2 → L3) ----

  async ingest(opts: {
    text: string;
    source: RagSource;
    sessionId?: string;
    ref?: string;
    replace?: boolean;
  }): Promise<IngestResult | null> {
    if (!(await this.ensureReady())) return null;
    try {
      return await this.ingestor!.ingest(opts);
    } catch (e) {
      console.warn('[rag] ingest failed:', (e as Error).message);
      return null;
    }
  }

  /**
   * Local section analysis of one imported document (v1.0.1 ③): summaries go
   * through the already-selected embedding model, so importing a library costs
   * no API calls and works offline. Best-effort by design — a machine whose
   * embedder is not ready keeps the document chunks it already has.
   */
  async summarizeDocument(docRef: string, text: string, name: string): Promise<number> {
    if (!this.deps.getSettings().enabled) return 0;
    if (!(await this.ensureReady())) return 0;
    try {
      return await this.ingestor!.ingestDocSummaries({
        docRef,
        text,
        metadata: { doc_name: name },
      });
    } catch (e) {
      console.warn(`[rag] section analysis failed for ${docRef}:`, (e as Error).message);
      return 0;
    }
  }

  ingestSessionMaterial(
    kind: 'resume' | 'jd',
    sessionId: string | undefined,
    ref: string | undefined,
    text: string,
  ): Promise<IngestResult | null> {
    // without a session id the material would leak into every session — skip
    if (!sessionId) return Promise.resolve(null);
    return this.ingest({ text, source: kind, sessionId, ref, replace: true });
  }

  /** drop every chunk of one global source (e.g. knowledge.md cleared) */
  clearSource(source: RagSource, sessionId?: string): number {
    if (!this.storeLoaded) return 0;
    return this.ensureStore().removeWhere(
      (r) => r.source === source && (r.sessionId ?? undefined) === (sessionId ?? undefined),
    );
  }

  /** drop one imported document: its chunks plus the section summaries derived from them */
  removeDocument(ref: string): number {
    if (!this.storeLoaded) return 0;
    return this.ensureStore().removeWhere((r) => r.source === 'doc' && belongsToDoc(r.ref, ref));
  }

  /** drop a session's material (session deleted) */
  dropSession(sessionId: string): number {
    if (!this.storeLoaded) return 0;
    return this.ensureStore().removeWhere((r) => r.sessionId === sessionId);
  }

  /**
   * Drop one session slot's indexed chunks after the user removed the document
   * from the answer pane. The Q&A pairs that came from that slot are dropped
   * with it (they carry `metadata.qa_from`), otherwise a removed resume would
   * keep serving its prepared answers forever.
   */
  dropSessionSlot(slot: 'resume' | 'jd', sessionId?: string): number {
    if (!this.storeLoaded) return 0;
    const store = this.ensureStore();
    const sameSession = (r: RagRecord): boolean =>
      (r.sessionId ?? undefined) === (sessionId ?? undefined);
    const docs = store.removeWhere((r) => r.source === slot && sameSession(r));
    const pairs = store.removeWhere(
      (r) =>
        r.source === 'qa' &&
        sameSession(r) &&
        (r.metadata as { qa_from?: unknown } | undefined)?.qa_from === slot,
    );
    return docs + pairs;
  }

  // ---- retrieval (L3) ----

  /**
   * (Re)load the pre-chunked knowledge base when the configured path changed.
   * Cheap by design: a stat, not a re-read, unless the file moved or was
   * rebuilt.
   */
  private ensureKb(): void {
    const want = (this.deps.getSettings().kbIndex ?? '').trim();
    if (!want) {
      if (this.kbPathLoaded !== null) {
        this.kb.clear();
        this.kbPathLoaded = null;
      }
      return;
    }
    if (this.kbPathLoaded === want && !this.kb.needsReload(want)) return;
    if (this.kb.load(want)) {
      const s = this.kb.state;
      console.log(`[rag] KB index: ${s.chunks} chunks / ${s.docs} docs, ${s.aliases} aliases`);
      this.kbPathLoaded = want;
    } else {
      console.warn(`[rag] KB index unavailable: ${this.kb.state.error}`);
      // remember the attempt so a missing path is not re-resolved per question
      this.kbPathLoaded = want;
    }
  }

  /**
   * Serve a live question. NEVER spawns the worker or waits for a download —
   * a question must not block on a 600 MB model fetch. Warm the service
   * explicitly ({@link ensureReady}, called on capture start / ingest / UI).
   * One query embedding feeds BOTH searches: material hits (for the RAG
   * block) and claimed-fact hits (for the consistency hint, upgrade P3).
   *
   * The pre-chunked knowledge base is queried first and is returned even when
   * the embedder is not ready: it needs no model, so a cold or offline machine
   * still gets grounded answers instead of silence.
   */
  /**
   * Cold-start fallback over the vector store's OWN records (user-imported
   * files live here, not in the external kbIndex folder). Without it, the
   * embedder's ~10–20 s model load window returned zero hits whenever kbIndex
   * was empty — and the model then invented a project the user never did.
   * Pure lexical matching: no embedder needed, sub-millisecond once built.
   */
  private ensureStoreLexIndex(): Promise<LexicalIndex<{ id: string; stem: string; extra: string; rec: RagRecord }>> {
    const store = this.ensureStore();
    if (!this.storeLex || this.storeLex.store !== store || this.storeLex.rev !== store.revision) {
      const recs = store.allRecords();
      const rev = store.revision;
      // Build in slices so the 12k-record index never blocks the main-process UI
      // for a whole second; concurrent callers share the same promise.
      const promise = (async () => {
        const index = new LexicalIndex<{ id: string; stem: string; extra: string; rec: RagRecord }>();
        for (let i = 0; i < recs.length; i++) {
          const r = recs[i];
          if (r.source !== 'fact') {
            if (r.source === 'qa') {
              const qa = parseQaRecord(r.text);
              index.add({
                id: String(r.id),
                stem: qa.question || r.text.slice(0, 120),
                extra: qa.answer || r.text,
                rec: r,
              });
            } else {
              index.add({ id: String(r.id), stem: r.ref ?? '', extra: r.text, rec: r });
            }
          }
          if (i % 400 === 399) await new Promise((res) => setImmediate(res));
        }
        return index;
      })();
      this.storeLex = { store, rev, promise };
    }
    return this.storeLex.promise;
  }

  private async searchStoreLexical(q: string, limit: number, sessionId?: string): Promise<MergedHitView[]> {
    const index = await this.ensureStoreLexIndex();
    const hits = index.search(q, {
      limit: Math.max(limit * 8, 40),
      minCover: 0.15,
      relaxed: true,
    });
    // Rank by questionOverlap — the SAME signal planTier uses to grade the
    // tier — so ranking and confidence cannot disagree (token-level cover gets
    // diluted by generic question-tail bigrams like 是什/什么).
    const ranked: { view: MergedHitView; ov: number }[] = [];
    for (const h of hits) {
      const r = h.doc.rec;
      // QA records are served verbatim through `qa` via findLexicalQaCandidates;
      // mixing them into document `hits` would inject the same answer twice.
      if (r.source === 'qa') continue;
      if (r.sessionId && r.sessionId !== sessionId) continue;
      const ov = questionOverlap(q, r.text);
      if (ov <= 0) continue;
      ranked.push({
        ov,
        view: { text: r.text, source: r.source, ref: r.ref, score: Number(h.score.toFixed(4)) },
      });
    }
    ranked.sort((a, b) => b.ov - a.ov || b.view.score - a.view.score);
    return ranked.slice(0, limit).map((x) => x.view);
  }

  /** in-flight dedupe so concurrent speculative + formal calls share one run */
  private retrieveInflight = new Map<string, Promise<RetrieveResult>>();

  retrieve(query: string, sessionId?: string, topK?: number): Promise<RetrieveResult> {
    const q = query.trim();
    const limit = topK ?? this.deps.getSettings().topK;
    const key = `${sessionId ?? ''}${String.fromCharCode(0)}${q}${String.fromCharCode(0)}${limit}`;
    const existing = this.retrieveInflight.get(key);
    if (existing) return existing;
    const p = this.retrieveInner(query, sessionId, topK).finally(() => {
      if (this.retrieveInflight.get(key) === p) this.retrieveInflight.delete(key);
    });
    this.retrieveInflight.set(key, p);
    return p;
  }

  /**
   * Model-free lexical retrieval over KB + vector-store docs + exact lexical QA
   * + lexical facts. Used by cold start, embedder-failure fallback, AND the
   * caller's hard-budget fallback (so a slow ONNX queue never leaves a live
   * question with zero material).
   */
  async retrieveLexical(query: string, sessionId?: string, topK?: number): Promise<RetrieveResult> {
    const t0 = Date.now();
    const q = query.trim();
    const s = this.deps.getSettings();
    const untiered: TierPlan = planRagTier({ topLexical: 0, hitCount: 0 }, { enabled: false });
    const empty: RetrieveResult = { hits: [], facts: [], qa: [], conflicts: [], ms: 0, tier: untiered };
    if (!s.enabled || q.length < MIN_QUERY_CHARS) return { ...empty, ms: 0 };
    const limit = topK ?? s.topK;
    this.ensureKb();
    const kbHits = this.kb.search(q, Math.max(limit * MERGE_OVERFETCH, 5));
    const kbAsView: MergedHitView[] = kbHits.map((h) => ({
      text: h.text,
      source: '知识库',
      ref: h.ref,
      score: h.score,
    }));
    const store = this.ensureStore();
    const storeLexHits = await this.searchStoreLexical(q, limit * MERGE_OVERFETCH, sessionId);
    const lexHits = mergeRetrieved<MergedHitView>(
      [
        { items: kbAsView, key: (h) => `kb:${h.ref}:${h.text.slice(0, 40)}` },
        { items: storeLexHits, key: (h) => `s:${h.source}:${h.ref}:${h.text.slice(0, 40)}` },
      ],
      limit,
    );
    const lexTier = this.planTier(q, s, lexHits, []);
    const blocked = lexTier.tier === 'none';

    // Prepared QA: literal-question match (bigram Jaccard >= 0.62) needs no model.
    const qaScope = store
      .allRecords()
      .filter((r) => r.source === 'qa' && (!r.sessionId || r.sessionId === sessionId));
    const qa = selectQaHits(q, findLexicalQaCandidates(q, qaScope), 2);

    // Facts: lexical overlap over the session's fact records (facts otherwise
    // vanish completely whenever the embedder is cold or times out).
    const factViews = store
      .allRecords()
      .filter((r) => r.source === 'fact' && (!r.sessionId || r.sessionId === sessionId))
      .map((r) => ({ text: r.text, ov: questionOverlap(q, r.text) }))
      .filter((x) => x.ov >= 0.2)
      .sort((a, b) => b.ov - a.ov)
      .slice(0, 4)
      .map((x) => ({ text: x.text, score: Number(x.ov.toFixed(4)) }));

    return {
      hits: blocked ? [] : lexHits,
      facts: factViews,
      qa,
      conflicts: blocked ? [] : kbHits.filter((h) => h.conflicting).map((h) => h.ref),
      tier: lexTier,
      ms: Date.now() - t0,
    };
  }

  private async retrieveInner(query: string, sessionId?: string, topK?: number): Promise<RetrieveResult> {
    const t0 = Date.now();
    const q = query.trim();
    const s = this.deps.getSettings();
    const untiered: TierPlan = planRagTier({ topLexical: 0, hitCount: 0 }, { enabled: false });
    const empty: RetrieveResult = { hits: [], facts: [], qa: [], conflicts: [], ms: 0, tier: untiered };
    if (!s.enabled || q.length < MIN_QUERY_CHARS) return { ...empty, ms: 0 };
    const limit = topK ?? s.topK;
    this.ensureKb();
    const kbHits = this.kb.search(q, Math.max(limit * MERGE_OVERFETCH, 5));
    const kbAsView: MergedHitView[] = kbHits.map((h) => ({
      text: h.text,
      source: '知识库',
      ref: h.ref,
      score: h.score,
    }));
    if (this.embedder.state !== 'ready') {
      return this.retrieveLexical(q, sessionId, limit);
    }
    // Local lexical index is in memory — run it alongside the embedding worker
    // so it costs zero extra latency and enriches both recall and tiering.
    const storeLexP = this.searchStoreLexical(q, limit * MERGE_OVERFETCH, sessionId).catch(() => [] as MergedHitView[]);
    try {
      const [qvec, storeLexHits] = await Promise.all([
        this.embedder.embedOne(q, 2_500, 'interactive'),
        storeLexP,
      ]);
      const store = this.ensureStore();
      // Prepared answers: combine dense QA candidates with literal lexical QA
      // candidates so an exact wording match is never screened out by the
      // 0.55 cosine prefilter (nor a non-overlap paraphrase wrongly admitted).
      const qaRecords = store
        .allRecords()
        .filter((r) => r.source === 'qa' && (!r.sessionId || r.sessionId === sessionId));
      const lexQa = findLexicalQaCandidates(q, qaRecords).slice(0, 4);
      const denseQa = store.search(qvec, {
        topK: 5,
        minScore: 0.2,
        sessionId,
        sources: ['qa'],
      });
      const seenQa = new Set<string>();
      const qaCandidates: QaSearchHit[] = [];
      for (const h of [...lexQa, ...denseQa]) {
        const id = (h.record as { id?: number }).id;
        const key = id !== undefined ? `id:${id}` : `t:${h.record.ref}:${h.record.text.slice(0, 60)}`;
        if (seenQa.has(key)) continue;
        seenQa.add(key);
        qaCandidates.push(h);
      }
      const qa = selectQaHits(q, qaCandidates);
      const denseAll = store
        .search(qvec, {
          topK: limit * MERGE_OVERFETCH,
          minScore: s.minScore,
          sessionId,
          excludeSources: ['fact', 'qa'],
        })
        .map(toHitView);
      const tier = this.planTier(q, s, kbHits, [...denseAll, ...storeLexHits]);
      const hits =
        tier.tier === 'none'
          ? []
          : mergeRetrieved<MergedHitView>([
              { items: kbAsView, key: (h) => `kb:${h.ref}:${h.text.slice(0, 40)}` },
              // separate RRF lists (not concatenated positions): a lexical-only
              // rank-0 hit starts at 1/(k+1) instead of behind denseAll's tail.
              // Shared `d:` key keeps the dense view (with raw cosine) when a
              // chunk appears in both channels, and sums its RRF rank weight.
              { items: denseAll, key: (h) => `d:${h.source}:${h.ref}:${h.text.slice(0, 40)}` },
              { items: storeLexHits, key: (h) => `d:${h.source}:${h.ref}:${h.text.slice(0, 40)}` },
            ], limit);
      const facts = store
        .search(qvec, { topK: 4, minScore: Math.max(0.35, s.minScore), sessionId, sources: ['fact'] })
        .map(toHitView);
      return {
        hits,
        facts,
        qa,
        conflicts: kbHits.filter((h) => h.conflicting).map((h) => h.ref),
        tier,
        ms: Date.now() - t0,
      };
    } catch (e) {
      console.warn('[rag] retrieve failed:', (e as Error).message);
      return this.retrieveLexical(q, sessionId, limit);
    }
  }

  /**
   * KB-1: decide the tier from the RAW scores of both channels.
   *
   * Two signals, best-of rather than blended: a hit that literally repeats the
   * question's terms is evidence even when the embedding drifts (「非极大值抑制」
   * vs NMS), and a high cosine is evidence even when the wording shares nothing
   * (a paraphrase). Only the top hit may speak for the block — a long tail of
   * 0.3-cosine chunks must not lift the tier of a question nothing matched.
   */
  private planTier(
    q: string,
    s: RagSettingsView,
    kbHits: { text: string }[],
    dense: { text: string; cosine?: number }[],
  ): TierPlan {
    const cosines = dense
      .map((h) => h.cosine)
      .filter((c): c is number => typeof c === 'number' && Number.isFinite(c));
    const topCosine = cosines.length ? Math.max(...cosines) : undefined;
    // the best hit is whichever channel produced the highest single signal; the
    // lexical score is measured against the question for both channels so the
    // two are comparable
    const lexicalOf = (text: string): number => questionOverlap(q, text);
    const kbLexical = kbHits.reduce((a, h) => Math.max(a, lexicalOf(h.text)), 0);
    const denseLexical = dense.reduce((a, h) => Math.max(a, lexicalOf(h.text)), 0);
    const topLexical = Math.max(kbLexical, denseLexical);
    const plan = planRagTier(
      { topCosine, topLexical, hitCount: kbHits.length + dense.length },
      { enabled: s.tieredInjection !== false },
    );
    if (s.tieredInjection !== false) {
      const cos = topCosine === undefined ? 'n/a' : topCosine.toFixed(2);
      console.log(`[rag] tier=${plan.tier} cos=${cos} lex=${topLexical.toFixed(2)} kb=${kbHits.length} dense=${dense.length}`);
    }
    return plan;
  }

  /** renderer search playground: bypasses the min-question-length gate */
  async searchForUi(query: string, sessionId?: string): Promise<RetrieveResult> {
    const t0 = Date.now();
    // The playground must show what a real question would retrieve, so the
    // model-free knowledge-base channel runs here too even if the embedder
    // never becomes ready.
    this.ensureKb();
    const kbHits = this.kb.search(query, 10);
    const kbAsView: MergedHitView[] = kbHits.map((h) => ({
      text: h.text,
      source: '知识库',
      ref: h.ref,
      score: h.score,
    }));
    const conflicts = kbHits.filter((h) => h.conflicting).map((h) => h.ref);
    if (!(await this.ensureReady())) {
      return {
        hits: kbAsView,
        facts: [],
        qa: [],
        conflicts,
        tier: this.planTier(query, this.deps.getSettings(), kbHits, []),
        ms: Date.now() - t0,
      };
    }
    const qvec = await this.embedder.embedOne(query, 5_000, 'interactive');
    const s = this.deps.getSettings();
    const store = this.ensureStore();
    const limit = Math.max(5, s.topK * 2);
    const dense: MergedHitView[] = store
      .search(qvec, { topK: limit * MERGE_OVERFETCH, minScore: 0, sessionId })
      .map(toHitView);
    return {
      // the playground lists everything at minScore 0 on purpose; the tier is
      // reported so a calibration session can read it off the same panel
      hits: mergeRetrieved<MergedHitView>([
        { items: kbAsView, key: (h) => `kb:${h.ref}:${h.text.slice(0, 40)}` },
        { items: dense, key: (h) => `d:${h.source}:${h.ref}:${h.text.slice(0, 40)}` },
      ], limit),
      facts: [],
      qa: [],
      conflicts,
      tier: this.planTier(query, s, kbHits, dense),
      ms: Date.now() - t0,
    };
  }

  /**
   * Prepared Q&A inside the L2 notes: the notes themselves ride the stable
   * prompt prefix, but their question/answer blocks become direct-hit records
   * too, so a note like 「问：… 答：…」 behaves exactly like one in a document.
   */
  ingestNotes(text: string): Promise<IngestResult | null> {
    return this.ingest({ text, source: 'custom_note', ref: 'notes', replace: true });
  }

  /**
   * Text of the indexed material, for the ASR term list (P1-1). Never spawns
   * the embedder: an index that was never loaded means there is nothing indexed
   * yet, which is a valid answer rather than a reason to pay a model load.
   * Only chunk records, not prepared answers — a Q&A pair is written in the
   * question's words, and those are already the words the engine gets right.
   */
  recordsForGlossary(limit = 400): string[] {
    // Load the index on demand. The ASR worker starts BEFORE the embedder is
    // warmed (startMainApp: startAsr() then rag.ensureReady()), so on the first
    // session of every boot the store is not loaded yet — and returning [] there
    // made the term list empty exactly when the feature is first noticed.
    // Reading index.json costs one parse and spawns no worker.
    if (!this.storeLoaded || !this.store) {
      try {
        if (!existsSync(this.indexPath)) return [];
        this.ensureStore();
      } catch {
        return [];
      }
    }
    if (!this.store) return [];
    return this.store
      .allRecords()
      .filter((r) => r.source !== 'qa' && r.source !== 'fact')
      .slice(0, limit)
      .map((r) => r.text);
  }

  /** true when the notes (or their Q&A) are already in the index */
  hasNotesRecords(): boolean {
    if (!this.storeLoaded || !this.store) return false;
    return this.store
      .allRecords()
      .some((r) => r.source === 'custom_note' || (r.source === 'qa' && r.ref === 'notes'));
  }

  /**
   * Every prepared answer the index currently holds — what a direct hit can
   * serve. Without a session only the global pairs are listed; with one, that
   * interview's own resume/JD pairs come too (same scope rule as retrieval).
   */
  listQa(sessionId?: string): { question: string; answer: string; ref?: string; sessionId?: string }[] {
    if (!this.storeLoaded || !this.store) return [];
    const out: { question: string; answer: string; ref?: string; sessionId?: string }[] = [];
    for (const r of this.store.allRecords()) {
      if (r.source !== 'qa') continue;
      if (r.sessionId !== undefined && r.sessionId !== sessionId) continue;
      const md = r.metadata as { question?: unknown; answer?: unknown } | undefined;
      const parsed = parseQaRecord(r.text);
      const question = typeof md?.question === 'string' && md.question ? md.question : parsed.question;
      const answer = typeof md?.answer === 'string' && md.answer ? md.answer : parsed.answer;
      if (!question || !answer) continue;
      out.push({ question, answer, ref: r.ref, sessionId: r.sessionId });
    }
    return out.sort((a, b) => a.question.localeCompare(b.question));
  }

  /** replace this session's claimed-fact records (upgrade P3) */
  async ingestFacts(sessionId: string, facts: string[]): Promise<IngestResult | null> {
    if (!(await this.ensureReady())) return null;
    try {
      return await this.ingestor!.ingestFacts(sessionId, facts);
    } catch (e) {
      console.warn('[rag] fact ingest failed:', (e as Error).message);
      return null;
    }
  }

  /**
   * Embed the bound pre-chunked KB into the dense vector store so retrieval
   * fuses lexical + semantic (RRF). The lexical channel alone mis-ranks
   * cross-domain term collisions (costmap↔C++ map, 观察者↔工厂); dense cosine
   * disambiguates them. One record per KB chunk — boundaries preserved, no
   * re-chunking. Idempotent: store.add dedups by hash+source+ref.
   */
  async seedVectorsFromKb(
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ records: number; failed: boolean }> {
    this.ensureKb();
    const chunks = this.kb.allChunks();
    if (!chunks.length) return { records: 0, failed: false };
    if (!(await this.ensureReady())) return { records: 0, failed: true };
    const store = this.ensureStore();
    const refOf = (c: { docId: string; section: string }): string => `${c.docId} §${c.section}`.trim();
    // resume-safe: skip chunks already embedded (a prior crash/restart left them)
    const existing = new Set(store.allRecords().filter((r) => r.source === 'doc').map((r) => r.ref));
    const pending = chunks.filter((c) => !existing.has(refOf(c)));
    const batch = 4;
    let done = chunks.length - pending.length;
    let failed = false;
    let skipped = 0;
    // embed a set of chunks, recycling the worker on the ONNX trap (exit 133);
    // returns null only when every attempt died
    const embedResilient = async (texts: string[]): Promise<Float32Array[] | null> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await this.embedder.embed(texts, 180_000, 'background');
        } catch (e) {
          console.warn(`[rag] seed embed attempt ${attempt} failed: ${(e as Error).message}; recycling worker`);
          await this.embedder.dispose();
          if (!(await this.ensureReady())) return null;
        }
      }
      return null;
    };
    const addChunk = (c: (typeof chunks)[number], v: Float32Array): void => {
      store.add({
        source: 'doc',
        ref: refOf(c),
        text: c.text,
        metadata: { kb_chunk: c.chunkId, doc_id: c.docId, section: c.section },
        embedding: v,
      });
    };
    for (let i = 0; i < pending.length; i += batch) {
      const slice = pending.slice(i, i + batch);
      const heads = slice.map((c) => c.text.slice(0, 2000));
      let vectors = await embedResilient(heads);
      if (vectors) {
        slice.forEach((c, j) => addChunk(c, vectors![j]));
      } else {
        // a poison chunk can trap the session deterministically — bisect to
        // single chunks and skip the one that keeps dying (lexical still covers it)
        for (let j = 0; j < slice.length; j++) {
          const one = await embedResilient([heads[j]]);
          if (one) addChunk(slice[j], one[0]);
          else {
            skipped++;
            console.warn(`[rag] seed skipping poison chunk ${refOf(slice[j])}`);
          }
        }
      }
      done += slice.length;
      onProgress?.(done, chunks.length);
      this.writer.flush(); // persist each batch so a hard crash resumes here
    }
    this.writer.flush();
    if (skipped) console.warn(`[rag] seed skipped ${skipped} poison chunks (lexical channel still covers them)`);
    return { records: done, failed };
  }

  // ---- reindex (model switch / dimension change) ----
  /** Re-embed every stored chunk with the CURRENT model. Texts survive a
   * dimension change because the index file keeps them; only vectors drop. */
  async reindex(): Promise<{ records: number; failed: boolean }> {
    const store = this.ensureStore();
    const records = store.allRecords();
    if (!records.length) return { records: 0, failed: false };

    const modelKey = getEmbeddingModel(this.deps.getSettings().model).key;
    const fresh = new VectorStore(modelKey, () => this.writer.request());
    const oldStore = this.store;
    this.store = fresh;
    this.ingestor = new RagIngestor(fresh, this.embedder);

    try {
      await this.embedder.ensure({
        modelKey,
        modelsDir: this.deps.modelsDir,
        remoteHost: this.deps.getSettings().remoteHost,
      });
      const batch = 8;
      let done = 0;
      for (let i = 0; i < records.length; i += batch) {
        const slice = records.slice(i, i + batch);
        // a 'qa' record is embedded as its QUESTION, not as the pair text
        const embedText = (r: RagRecord): string =>
          r.source === 'qa' && typeof r.metadata?.question === 'string' && r.metadata.question
            ? (r.metadata.question as string)
            : r.text;
        const vectors = await this.embedder.embed(slice.map((r) => embedText(r).slice(0, 2000)), 60_000, 'background');
        for (let j = 0; j < slice.length; j++) {
          const r: RagRecord = slice[j];
          fresh.add({
            source: r.source,
            sessionId: r.sessionId,
            ref: r.ref,
            text: r.text,
            metadata: r.metadata,
            embedding: vectors[j],
          });
        }
        done += slice.length;
        console.log(`[rag] reindex ${done}/${records.length}`);
      }
      this.writer.flush();
      return { records: records.length, failed: false };
    } catch (e) {
      console.error('[rag] reindex failed, restoring previous vectors:', (e as Error).message);
      this.store = oldStore;
      this.ingestor = new RagIngestor(oldStore!, this.embedder);
      return { records: records.length, failed: true };
    }
  }

  // ---- status ----

  status(): {
    enabled: boolean;
    state: 'idle' | 'loading' | 'ready' | 'error';
    modelKey: string;
    modelHfId: string;
    dim: number;
    modelLocal: boolean;
    source: 'local' | 'download' | null;
    loadMs: number | null;
    chunks: number;
    bySource: Record<string, number>;
    lastError: string;
    downloadPct: number | null;
    /**
     * Pre-chunked knowledge base. `configured` is the setting, so the UI can
     * show the bound path even before anything has been loaded — the index is
     * read on the first question, not at boot.
     */
    kb: {
      configured: string;
      loaded: boolean;
      chunks: number;
      docs: number;
      aliases: number;
      error: string;
    };
  } {
    const desc = getEmbeddingModel(this.deps.getSettings().model);
    const store = this.storeLoaded && this.store ? this.store : null;
    const chunks = store ? store.size : 0;
    const kb = this.kb.state;
    return {
      enabled: this.deps.getSettings().enabled,
      state: this.embedder.state,
      modelKey: desc.key,
      modelHfId: desc.hfId,
      dim: this.embedder.ready?.dim ?? desc.dim,
      modelLocal: existsSync(join(this.deps.modelsDir, desc.hfId, 'config.json')),
      source: this.embedder.ready?.source ?? null,
      loadMs: this.embedder.ready?.loadMs ?? null,
      chunks,
      bySource: store ? store.countsBySource() : {},
      // one field, two possible incidents: the model, else the index file
      lastError: this.embedder.lastError || this.persistError,
      downloadPct: this.embedder.state === 'loading' ? this.lastDownloadPct : null,
      kb: {
        configured: (this.deps.getSettings().kbIndex ?? '').trim(),
        loaded: kb.loaded,
        chunks: kb.chunks,
        docs: kb.docs,
        aliases: kb.aliases,
        error: kb.error,
      },
    };
  }

  /**
   * Point the retriever at a pre-chunked knowledge base and report what it
   * actually read. Loading eagerly here (rather than waiting for the first
   * question) is the point: the settings row must be able to say "569 块 / 69 篇"
   * or name the reason it did not, instead of silently doing nothing later.
   */
  bindKb(dirOrFile: string): { ok: boolean; error: string; chunks: number; docs: number; aliases: number } {
    const ok = this.kb.load(dirOrFile);
    const s = this.kb.state;
    if (ok) this.kbPathLoaded = dirOrFile;
    else this.kbPathLoaded = null;
    return {
      ok,
      error: s.error,
      chunks: s.chunks,
      docs: s.docs,
      aliases: s.aliases,
    };
  }

  /** forget the knowledge base (settings cleared, index dropped) */
  unbindKb(): void {
    this.kb.clear();
    this.kbPathLoaded = null;
  }

  /**
   * The bound knowledge base's own term evidence, for the ASR glossary (P1-1).
   * `aliases` are the file's term equivalences (NMS ⇄ 非极大值抑制) — the single
   * best term source there is — and `scenarios` are the chunk-level keywords the
   * autoKb build already derived. Empty when nothing is bound.
   */
  kbSample(): { aliases: Record<string, string[]>; scenarios: string[] } | null {
    this.ensureKb();
    const s = this.kb.state;
    if (!s.loaded) return null;
    const aliases = this.kb.aliasTable();
    const scenarios: string[] = [];
    for (const c of this.kb.allChunks()) {
      for (const sc of c.scenarios) if (scenarios.length < 200) scenarios.push(sc);
    }
    // an index with no aliases and no scenarios carries no term evidence;
    // returning it would make the caller think the KB channel answered
    if (!scenarios.length && Object.keys(aliases).length === 0) return null;
    return { aliases, scenarios };
  }

  async dispose(): Promise<void> {
    this.writer.flush();
    await this.embedder.dispose();
  }
}
