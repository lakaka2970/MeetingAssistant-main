/**
 * 知识库 tab of the settings hub (was its own KnowledgePanel overlay).
 *
 * Read-only over IPC by design: chunking, embedding and persistence all live
 * in the main process; this tab only previews retrieval, edits notes and binds
 * a pre-chunked knowledge base. The panel chrome (title + close ✕) now comes
 * from the hub's OverlayShell, so this component returns a bare fragment.
 */
import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { EMBEDDING_MODELS } from '../../../shared/embeddingModels';
import type {
  KnowledgeFilesState,
  KnowledgeImportItem,
  KnowledgeImportProgress,
  PreparedQaView,
  RagHitView,
  RagStatus,
  SkillView,
} from '../../../shared/protocol';

import { SafeSelect } from '../SafeSelect';
const SOURCE_KEYS = {
  resume: 'sourceResume',
  jd: 'sourceJd',
  knowledge: 'sourceKnowledge',
  doc: 'sourceDoc',
  custom_note: 'sourceNote',
  fact: 'sourceFact',
  transcript: 'sourceTranscript',
  qa: 'sourceQa',
} as const;

export function KnowledgeTab({
  sessionId,
}: {
  /** the interview currently open — its own resume/JD pairs are listed too */
  sessionId?: string;
}) {
  const t = useT();
  const [status, setStatus] = useState<RagStatus | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<RagHitView[] | null>(null);
  const [searchMs, setSearchMs] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const [notes, setNotes] = useState<string>('');
  const [notesDirty, setNotesDirty] = useState(false);
  const [notesNotice, setNotesNotice] = useState<string | null>(null);
  const [notesMax, setNotesMax] = useState(8000);
  const [reindexing, setReindexing] = useState(false);
  const [reindexNotice, setReindexNotice] = useState<string | null>(null);
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [library, setLibrary] = useState<KnowledgeFilesState>({ files: [], chars: 0 });
  const [importing, setImporting] = useState(false);
  /** live import state: progress counters plus every file settled so far */
  const [importRun, setImportRun] = useState<KnowledgeImportProgress & {
    items: KnowledgeImportItem[];
  } | null>(null);
  /** in flight: the folder dialog, the index read, or the unbind */
  const [bindingKb, setBindingKb] = useState(false);
  const [buildingKb, setBuildingKb] = useState(false);
  const [kbBuildProgress, setKbBuildProgress] = useState<string | null>(null);
  const [kbBuildNotice, setKbBuildNotice] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [seedProgress, setSeedProgress] = useState<string | null>(null);
  const [seedNotice, setSeedNotice] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  /** the prepared Q&A pairs the index detected (what a direct hit can serve) */
  const [qaList, setQaList] = useState<PreparedQaView[]>([]);
  const [qaOpen, setQaOpen] = useState(false);
  /** KB-1: whether the recall block is sized/worded by confidence */
  const [tieredOn, setTieredOn] = useState(true);

  const refreshQa = useCallback(() => {
    void window.mc
      .ragQaList(sessionId)
      .then(setQaList)
      .catch(() => setQaList([]));
  }, [sessionId]);

  useEffect(() => {
    void window.mc
      .getSettings()
      .then((p) => setTieredOn(p.rag.tieredInjection))
      .catch(() => {});
  }, []);

  const refreshStatus = useCallback(() => {
    void window.mc
      .ragStatus()
      .then(setStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshStatus();
    refreshQa();
    const off = window.mc.onRagStatus((s) => setStatus(s));
    void window.mc
      .notesGet()
      .then((n) => {
        setNotes(n.text);
        setNotesMax(n.maxChars);
      })
      .catch(() => {});
    void window.mc
      .skillsList()
      .then(setSkills)
      .catch(() => {});
    void window.mc
      .listKnowledgeFiles()
      .then(setLibrary)
      .catch(() => {});
    return off;
  }, [refreshStatus, refreshQa]);

  // The import runs in main and pushes one event per file, so a 300-document
  // folder reports as it goes instead of looking frozen until the invoke lands.
  useEffect(() => {
    const off = window.mc.onKnowledgeImportProgress((p) => {
      setImportRun((prev) => ({
        done: p.done,
        total: p.total,
        items: p.item ? [...(prev?.items ?? []), p.item] : (prev?.items ?? []),
      }));
    });
    return off;
  }, []);

  // one-click KB build pushes extract/llm/write stage progress from main
  useEffect(() => {
    const stageLabel = {
      extract: t.knowledge.autoKbStageExtract,
      llm: t.knowledge.autoKbStageLlm,
      write: t.knowledge.autoKbStageWrite,
    };
    const off = window.mc.onAutoKbProgress((p) => {
      setKbBuildProgress(`${stageLabel[p.stage]} ${p.done}/${p.total}${p.file ? ` · ${p.file}` : ''}`);
    });
    return off;
  }, [t]);

  const buildKb = useCallback(async () => {
    setBuildingKb(true);
    setKbBuildNotice(null);
    setKbBuildProgress(null);
    try {
      const r = await window.mc.autoKbBuild();
      if (r) {
        setKbBuildNotice(
          r.ok
            ? t.knowledge.autoKbDone(r.chunks, r.docs, r.llmAssisted)
            : t.knowledge.autoKbFailed(r.error ?? ''),
        );
        refreshStatus();
      }
    } catch (e) {
      setKbBuildNotice((e as Error).message);
    } finally {
      setBuildingKb(false);
      setKbBuildProgress(null);
    }
  }, [t, refreshStatus]);

  // dense-index seeding progress (lexical+semantic fusion for accuracy)
  useEffect(() => {
    const off = window.mc.onRagSeedProgress((p) => {
      setSeedProgress(t.knowledge.seedProgress(p.done, p.total));
    });
    return off;
  }, [t]);

  const seedVectors = useCallback(async () => {
    setSeeding(true);
    setSeedNotice(null);
    setSeedProgress(null);
    try {
      const r = await window.mc.ragSeedVectors();
      setSeedNotice(r.failed ? t.knowledge.seedFailed : t.knowledge.seedDone(r.records));
      refreshStatus();
    } catch (e) {
      setSeedNotice((e as Error).message);
    } finally {
      setSeeding(false);
      setSeedProgress(null);
    }
  }, [t, refreshStatus]);

  const search = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    try {
      // scoped like a real question: this interview's own material plus global
      const r = await window.mc.ragSearch({ query: q, sessionId });
      setHits(r.hits);
      setSearchMs(r.ms);
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  }, [query, sessionId]);

  const saveNotes = useCallback(async () => {
    setNotesNotice(null);
    try {
      const r = await window.mc.notesSet(notes);
      if (r.ok) {
        setNotesNotice(t.knowledge.notesSaved);
        setNotesDirty(false);
        refreshStatus();
        // main re-indexes the notes' Q&A in the background — give it a beat
        setTimeout(refreshQa, 800);
      } else {
        setNotesNotice(t.knowledge.notesTooLong(notesMax));
      }
    } catch (e) {
      setNotesNotice((e as Error).message);
    }
  }, [notes, notesMax, t, refreshStatus, refreshQa]);

  const reindex = useCallback(
    async (model?: string) => {
      setReindexing(true);
      setReindexNotice(null);
      try {
        const s = await window.mc.ragReindex(model);
        setStatus(s);
        setReindexNotice(t.knowledge.reindexDone(s.chunks));
      } catch {
        setReindexNotice(t.knowledge.reindexFailed);
      } finally {
        setReindexing(false);
      }
    },
    [t],
  );

  const importFiles = useCallback(async () => {
    setImporting(true);
    setImportNotice(null);
    setImportRun(null);
    try {
      const r = await window.mc.importKnowledgeFiles();
      setImportRun({ done: r.items.length, total: r.items.length, items: r.items });
      setImportNotice(t.knowledge.importResult(r));
      setLibrary(await window.mc.listKnowledgeFiles());
      refreshStatus();
      refreshQa();
    } catch (e) {
      setImportNotice((e as Error).message);
    } finally {
      setImporting(false);
    }
  }, [t, refreshStatus, refreshQa]);

  const importDir = useCallback(async () => {
    setImporting(true);
    setImportNotice(null);
    setImportRun(null);
    try {
      const r = await window.mc.importKnowledgeDir();
      setImportRun({ done: r.items.length, total: r.items.length, items: r.items });
      setImportNotice(t.knowledge.importResult(r));
      setLibrary(await window.mc.listKnowledgeFiles());
      refreshStatus();
      refreshQa();
    } catch (e) {
      setImportNotice((e as Error).message);
    } finally {
      setImporting(false);
    }
  }, [t, refreshStatus, refreshQa]);

  const removeFile = useCallback(
    async (ref: string) => {
      setLibrary(await window.mc.removeKnowledgeFile(ref));
      refreshStatus();
    },
    [refreshStatus],
  );

  const clearLibrary = useCallback(async () => {
    if (!window.confirm(t.knowledge.clearLibraryConfirm)) return;
    setLibrary(await window.mc.clearKnowledgeFiles());
    refreshStatus();
  }, [t, refreshStatus]);

  const stateLabel = !status
    ? ''
    : status.state === 'ready'
      ? t.knowledge.stateReady
      : status.state === 'loading'
        ? t.knowledge.stateLoading
        : status.state === 'error'
          ? t.knowledge.stateError
          : t.knowledge.stateIdle;

  return (
    <>
      <div className="settings-hint">{t.knowledge.intro}</div>

      {/* ---- status ---- */}
      <div className="settings-row">
        <span className="settings-label">{t.knowledge.modelLabel}</span>
        <SafeSelect
          value={status?.modelKey ?? 'bge-m3'}
          disabled={reindexing}
          onChange={(e) => void reindex(e.target.value)}
        >
          {Object.values(EMBEDDING_MODELS).map((m) => (
            <option key={m.key} value={m.key}>
              {t.uiLang === 'zh' ? m.labelZh : m.labelEn}（{m.dim}d · ~{m.sizeHintMb}MB）
            </option>
          ))}
        </SafeSelect>
        <span className="settings-inline-hint">
          {status?.modelLocal ? t.knowledge.modelLocal : t.knowledge.modelDownload}
        </span>
      </div>
      <div className="settings-inline-hint">
        {stateLabel}
        {status?.state === 'loading' && status.downloadPct !== null
          ? ` · ${t.knowledge.downloadPct(status.downloadPct)}`
          : ''}
        {status ? ` · ${t.knowledge.chunksLabel(status.chunks)}` : ''}
        {status?.lastError ? ` · ${status.lastError}` : ''}
      </div>
      {status && status.chunks > 0 && (
        <div className="settings-inline-hint">
          {t.knowledge.bySourceLabel}:{' '}
          {Object.entries(status.bySource)
            .map(([src, n]) => `${t.knowledge[SOURCE_KEYS[src as keyof typeof SOURCE_KEYS] ?? 'sourceKnowledge']} ${n}`)
            .join(' · ')}
        </div>
      )}

      {/* ---- pre-chunked knowledge base ---- */}
      <div className="settings-section">{t.knowledge.kbTitle}</div>
      <div className="settings-hint">{t.knowledge.kbHint}</div>
      {/* state first, actions after: the buttons act on the path and the load
          result printed above them, and reversing that reads as an orphaned
          control bar */}
      <div className="settings-inline-hint" style={{ userSelect: 'all' }}>
        {status?.kb.configured || t.knowledge.kbNone}
      </div>
      {status?.kb.loaded ? (
        <div className="settings-inline-hint">
          {t.knowledge.kbLoaded(status.kb.chunks, status.kb.docs, status.kb.aliases)}
        </div>
      ) : status?.kb.configured ? (
        <div className="settings-warn">
          {status.kb.error ? t.knowledge.kbError(status.kb.error) : t.knowledge.kbNotLoaded}
        </div>
      ) : null}
      <div className="settings-actions">
        <button
          className="btn btn-primary"
          disabled={bindingKb}
          onClick={() => {
            setBindingKb(true);
            void window.mc
              .ragBindKb()
              .then((s) => {
                // null = the dialog was cancelled: keep showing the old binding
                if (s) setStatus(s);
              })
              .catch(() => {})
              .finally(() => setBindingKb(false));
          }}
        >
          {t.knowledge.kbBindBtn}
        </button>
        {status?.kb.configured ? (
          <button
            className="btn"
            disabled={bindingKb}
            onClick={() => {
              setBindingKb(true);
              void window.mc
                .ragUnbindKb()
                .then(setStatus)
                .catch(() => {})
                .finally(() => setBindingKb(false));
            }}
          >
            {t.knowledge.kbUnbindBtn}
          </button>
        ) : null}
      </div>

      {/* KB-1 rollback: one click back to the pre-v1.0.4 injection behaviour.
          No other surface edits rag.*, so this is the only place the switch can
          live without inventing a new settings tab. */}
      <div className="settings-section">{t.knowledge.tieredTitle}</div>
      <div className="settings-row">
        <label>{t.knowledge.tieredLabel}</label>
        <SafeSelect
          value={tieredOn ? 'on' : 'off'}
          onChange={(e) => {
            const on = e.target.value === 'on';
            setTieredOn(on);
            void window.mc
              .setSettings({ rag: { tieredInjection: on } })
              .catch(() => setTieredOn(!on)); // a failed save must not lie to the user
          }}
        >
          <option value="on">{t.settings.autoLaunchOn}</option>
          <option value="off">{t.settings.autoLaunchOff}</option>
        </SafeSelect>
      </div>
      <div className="settings-hint">{t.knowledge.tieredHint}</div>

      {/* ---- dense semantic index over the bound KB (accuracy) ---- */}
      {status?.kb.loaded ? (
        <>
          <div className="settings-hint">{t.knowledge.seedHint}</div>
          <div className="settings-actions">
            <button className="btn" disabled={seeding || buildingKb} onClick={() => void seedVectors()}>
              {t.knowledge.seedBtn}
            </button>
          </div>
          {seeding && seedProgress ? (
            <div className="settings-inline-hint">{seedProgress}</div>
          ) : null}
          {seedNotice && <div className="settings-inline-hint">{seedNotice}</div>}
        </>
      ) : null}

      {/* ---- one-click auto build (batch → chunk → LLM keywords → bind) ---- */}
      <div className="settings-hint">{t.knowledge.autoKbHint}</div>
      <div className="settings-actions">
        <button className="btn" disabled={buildingKb || bindingKb} onClick={() => void buildKb()}>
          {t.knowledge.autoKbBtn}
        </button>
      </div>
      {buildingKb && kbBuildProgress ? (
        <div className="settings-inline-hint">{kbBuildProgress}</div>
      ) : null}
      {kbBuildNotice && <div className="settings-inline-hint">{kbBuildNotice}</div>}

      {/* ---- document library (multi-file import) ---- */}
      <div className="settings-section">{t.knowledge.libraryTitle}</div>
      <div className="settings-hint">{t.knowledge.libraryHint}</div>
      <div className="settings-actions">
        <button className="btn btn-primary" disabled={importing} onClick={() => void importFiles()}>
          {t.knowledge.importFilesBtn}
        </button>
        <button className="btn" disabled={importing} onClick={() => void importDir()}>
          {t.knowledge.importDirBtn}
        </button>
      </div>
      {importing && importRun ? (
        <div className="settings-inline-hint">
          {t.knowledge.importProgress(importRun.done, importRun.total)}
        </div>
      ) : null}
      {importRun && importRun.items.length > 0 ? (
        <div className="knowledge-hits">
          {importRun.items.map((it, i) => (
            <div key={`${it.ref ?? it.name}-${i}`} className="knowledge-hit">
              <div
                className="knowledge-hit-meta"
                title={it.status === 'failed' ? it.detail : undefined}
              >
                {it.name} · {t.knowledge.importItemStatus[it.status]}
                {it.reason ? ` · ${t.knowledge.importItemReason[it.reason]}` : ''}
                {it.status === 'imported'
                  ? ` · ${t.knowledge.importItemChunks(it.chunks ?? 0)}`
                  : ''}
                {it.summaries ? ` · ${t.knowledge.importItemSummaries(it.summaries)}` : ''}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {library.files.length > 0 ? (
        <>
          <div className="knowledge-hits">
            {library.files.map((f) => (
              <div key={f.ref} className="knowledge-hit">
                <div
                  className="knowledge-hit-meta"
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                >
                  <span>
                    {f.name} · {t.knowledge.libraryChars(f.chars)}
                  </span>
                  <button className="btn btn-sm" onClick={() => void removeFile(f.ref)}>
                    {t.knowledge.removeFile}
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="settings-actions">
            <button className="btn" onClick={() => void clearLibrary()}>
              {t.knowledge.clearLibrary}
            </button>
          </div>
        </>
      ) : (
        <div className="settings-inline-hint">{t.knowledge.libraryEmpty}</div>
      )}
      {importNotice && <div className="settings-inline-hint">{importNotice}</div>}

      {/* ---- prepared answers (auto-detected Q&A → direct hits) ---- */}
      <div className="settings-section">{t.knowledge.qaTitle}</div>
      <div className="settings-hint">{t.knowledge.qaHint}</div>
      <div className="settings-actions">
        <span className="settings-inline-hint">{t.knowledge.qaCount(qaList.length)}</span>
        {qaList.length > 0 && (
          <button className="btn" onClick={() => setQaOpen((v) => !v)}>
            {t.knowledge.qaBtn}
          </button>
        )}
      </div>
      {qaList.length === 0 ? (
        <div className="settings-inline-hint">{t.knowledge.qaEmpty}</div>
      ) : (
        qaOpen && (
          <div className="knowledge-hits">
            {qaList.map((p) => (
              <div key={`${p.ref ?? ''}|${p.question}`} className="knowledge-hit">
                <div
                  className="knowledge-hit-meta"
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}
                >
                  <span style={{ fontWeight: 600 }}>{p.question}</span>
                  <span style={{ flexShrink: 0 }}>
                    {[p.ref, p.sessionId ? t.knowledge.qaThisSession : t.knowledge.qaGlobal]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <div className="knowledge-hit-text">{p.answer}</div>
              </div>
            ))}
          </div>
        )
      )}

      {/* ---- search playground ---- */}
      <div className="settings-section">{t.knowledge.searchTitle}</div>
      <div className="settings-hint">{t.knowledge.searchHint}</div>
      <div className="settings-row">
        <input
          style={{ flex: 1 }}
          value={query}
          placeholder={t.knowledge.searchPlaceholder}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void search();
          }}
        />
        <button className="btn btn-primary" disabled={searching || !query.trim()} onClick={() => void search()}>
          {searching ? t.knowledge.searching : t.knowledge.searchBtn}
        </button>
      </div>
      {hits !== null && (
        <div className="knowledge-hits">
          {hits.length === 0 && <div className="settings-inline-hint">{t.knowledge.searchNoHits}</div>}
          {hits.map((h, i) => (
            <div key={i} className="knowledge-hit">
              <div className="knowledge-hit-meta">
                [{h.source}
                {h.ref ? `|${h.ref}` : ''}] · {h.score.toFixed(3)}
                {searchMs !== null && i === 0 ? ` · ${t.knowledge.searchMs(searchMs)}` : ''}
              </div>
              <div className="knowledge-hit-text">{h.text}</div>
            </div>
          ))}
        </div>
      )}

      {/* ---- L2 notes ---- */}
      <div className="settings-section">{t.knowledge.notesTitle}</div>
      <div className="settings-hint">{t.knowledge.notesHint}</div>
      <textarea
        className="knowledge-notes"
        value={notes}
        placeholder={t.knowledge.notesPlaceholder}
        spellCheck={false}
        onChange={(e) => {
          setNotes(e.target.value);
          setNotesDirty(true);
        }}
      />
      <div className="settings-actions">
        <span className="settings-inline-hint">
          {t.knowledge.notesChars(notes.length, notesMax)}
        </span>
        <button className="btn btn-primary" disabled={!notesDirty} onClick={() => void saveNotes()}>
          {t.knowledge.notesSave}
        </button>
        {notesNotice && <span className="settings-inline-hint">{notesNotice}</span>}
      </div>

      {/* ---- reindex ---- */}
      <div className="settings-hint">{t.knowledge.reindexHint}</div>
      <div className="settings-actions">
        <button className="btn" disabled={reindexing} onClick={() => void reindex()}>
          {reindexing ? t.knowledge.reindexing : t.knowledge.reindexBtn}
        </button>
        {reindexNotice && <span className="settings-inline-hint">{reindexNotice}</span>}
      </div>

      {/* ---- skills (upgrade P3) ---- */}
      <div className="settings-section">{t.knowledge.skillsTitle}</div>
      <div className="settings-hint">{t.knowledge.skillsHint}</div>
      {skills.length === 0 ? (
        <div className="settings-inline-hint">{t.knowledge.skillsEmpty}</div>
      ) : (
        <div className="knowledge-hits">
          {skills.map((s) => (
            <div key={s.trigger} className="knowledge-hit">
              <div className="knowledge-hit-meta">
                <code>{s.trigger}</code> · {s.name}
              </div>
              <div className="knowledge-hit-text">{s.description}</div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
