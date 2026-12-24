import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type {
  AnswerLang,
  AsrEvent,
  ExamEvent,
  KbSlot,
  LlmAskPayload,
  PublicSettings,
  StoredSession,
  UpdaterView,
} from '../shared/protocol';
import {
  appendSegment,
  applySegmentRevision,
  nextSegmentId,
  percentile,
  recordSegmentOrigin,
  reindexSegments,
  revertSegmentRevision,
  type SegmentOrigin,
  type TranscriptSegment,
} from '../shared/transcript';
import { PANEL_ALPHA_DEFAULT, RAIL_SPLIT_DEFAULT } from '../shared/protocol';
import {
  clearInFlight,
  debounceWindowFor,
  markStreamed,
  planAsk,
  startInFlight,
  type InFlightAsk,
} from '../shared/speculativeAsk';
import {
  PERSIST_IDLE_DEBOUNCE_MS,
  PERSIST_STREAM_INTERVAL_MS,
  afterFallbackLabel,
  buildTurnHistory,
  updateTurnInSessions,
} from '../shared/sessionTurns';
import { recordSpecAskEvent, specAskStats } from '../shared/specAskStats';
import { themSourceFor } from '../shared/platform';
import { deriveServiceHealth } from '../shared/healthState';
import { LoopbackCapture } from './audio/loopbackCapture';
import { MicCapture, listMics } from './audio/micCapture';
import { TitleBar } from './components/TitleBar';
import { SettingsPanel } from './components/SettingsPanel';
import type { SettingsSection } from './components/SettingsPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { HelpPanel } from './components/HelpPanel';
import type { SettingsTab } from './components/settings/types';
import { StatusBar } from './components/StatusBar';
import { UpdateBanner } from './components/UpdateBanner';
import { PromptFocus, type AnswerTurn } from './components/prompt/PromptFocus';
import { TranscriptRail } from './components/prompt/TranscriptRail';
import type { AnswerStylePick } from './components/prompt/AnswerStylePopover';
import { DEFAULT_EXPERTISE, DEFAULT_RICHNESS } from '../shared/answerStyle';
import { I18nProvider, getDict, type Dict } from './i18n';

/** the one in-window overlay that can be open at a time (knowledge/health are hub tabs) */
type OverlayPanel =
  | { view: 'settings'; tab: SettingsTab; section?: SettingsSection }
  | { view: 'diagnostics' }
  | { view: 'help' };

export interface AsrUiState {
  phase: 'loading' | 'ready' | 'error';
  ep?: string;
  gpuSuspect?: boolean;
  workerState: 'loading' | 'listening' | 'speech' | 'transcribing' | 'stopped';
  lastError?: string;
}

export interface HudStats {
  lastE2eMs?: number;
  lastInferMs?: number;
  p50?: number;
  p95?: number;
  count: number;
  /** pipeline-latency ④: speech end → first answer delta, continuous mode */
  lastFtMs?: number;
  ftP50?: number;
  ftP95?: number;
}

const MAX_TURNS = 200;
// v2: only the last 8 turns ride along verbatim — the rolling memo carries
// older context, keeping per-request tokens flat as the interview runs long
const HISTORY_TURNS = 8;

let seq = 0;
const uid = (p: string) => `${p}-${++seq}-${Date.now()}`;

function newSession(name: string): StoredSession {
  return { id: uid('s'), name, createdAt: Date.now(), turns: [], segments: [] };
}

/** legacy single-slot KB → resume slot (dual-slot material, P0-2) */
function migrateKbSlots(s: StoredSession, fallbackName: string): StoredSession {
  if (!s.kbText || s.resumeText) return s;
  const { kbName, kbText, ...rest } = s;
  return { ...rest, resumeName: kbName ?? fallbackName, resumeText: kbText };
}

/** first-question topic → a short session title */
function deriveName(text: string, fallback: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return fallback;
  return t.length > 14 ? t.slice(0, 14) + '…' : t;
}

export function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [overlayProt, setOverlayProt] = useState<{ contentProtection: boolean; passThrough: boolean }>({
    contentProtection: true,
    passThrough: false,
  });
  useEffect(() => {
    const off = window.mc.onStealthState(setOverlayProt);
    void window.mc.getStealthState().then(setOverlayProt).catch(() => undefined);
    return off;
  }, []);
  useEffect(() => {
    document.documentElement.dataset.stealth = overlayProt.contentProtection ? 'true' : 'false';
  }, [overlayProt.contentProtection]);
  /** v1.0.4: what main says this machine can do about a newer release */
  const [updaterView, setUpdaterView] = useState<UpdaterView | null>(null);
  /** the restart confirmation is open — raised by the banner or by the tray */
  const [installConfirm, setInstallConfirm] = useState(false);
  const [asr, setAsr] = useState<AsrUiState>({ phase: 'loading', workerState: 'loading' });
  const [capturing, setCapturing] = useState(false);
  /**
   * The single in-window overlay surface. 知识库 and 服务状态 are now tabs of
   * the settings hub, so they open it on their tab rather than owning a boolean
   * each; help and diagnostics stay separate full panels.
   */
  const [openPanel, setOpenPanel] = useState<OverlayPanel | null>(null);
  /** upgrade P0: prefix-cache hit rate over the last answers (0-100, null = n/a) */
  const [cacheHitRate, setCacheHitRate] = useState<number | null>(null);
  /** upgrade P0: embed worker state for the status-bar chip */
  const [ragState, setRagState] = useState<'idle' | 'loading' | 'ready' | 'error' | 'off'>('idle');
  const [showHud, setShowHud] = useState(true);
  const [hud, setHud] = useState<HudStats>({ count: 0 });
  const [continuous, setContinuous] = useState(false);
  const [mics, setMics] = useState<{ deviceId: string; label: string }[]>([]);
  const [micActive, setMicActive] = useState(false);
  const [partials, setPartials] = useState<{ them?: string; me?: string }>({});
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [currentId, setCurrentId] = useState<string>('');
  const [kbNotice, setKbNotice] = useState<string | null>(null);

  const loopbackRef = useRef<LoopbackCapture | null>(null);
  const themInputRef = useRef<MicCapture | null>(null);
  const micRef = useRef<MicCapture | null>(null);
  const settingsRef = useRef<PublicSettings | null>(null);
  const e2eSamples = useRef<number[]>([]);
  /** pipeline-latency ④: requestId → the speechEndTs of the question line */
  const speechEndRef = useRef(new Map<string, number>());
  /**
   * P2: sessionId → (worker segment id → bubble it landed in). The map is per
   * session because bubble ids are per session; a revision carries only the
   * worker id, so the current session picks the right translation.
   */
  const segOriginsRef = useRef(new Map<string, Map<number, SegmentOrigin>>());
  /** sessionId -> (transcript bubbleId -> latest continuous requestId for that bubble) */
  const turnBubbleRef = useRef(new Map<string, Map<number, string>>());
  const ftSamples = useRef<number[]>([]);
  const sessionsRef = useRef<StoredSession[]>([]);
  const currentIdRef = useRef<string>('');
  const answerLangRef = useRef<AnswerLang>('chinese');
  const loaded = useRef(false);
  /** rolling {hit, miss} samples for the prefix-cache chip (last 10 answers) */
  const cacheWindowRef = useRef<{ hit: number; miss: number }[]>([]);
  /** upgrade P1.5: the main-process native loopback is driving 'them' audio */
  const nativeActiveRef = useRef(false);

  // UI language: settings-driven; ref mirror so stable callbacks stay fresh
  const t = getDict(settings?.ui.lang);
  const tRef = useRef<Dict>(t);
  tRef.current = t;

  if (!loopbackRef.current) loopbackRef.current = new LoopbackCapture();
  if (!themInputRef.current) themInputRef.current = new MicCapture();
  if (!micRef.current) micRef.current = new MicCapture();
  settingsRef.current = settings;
  sessionsRef.current = sessions;
  currentIdRef.current = currentId;

  const current = useMemo(
    () => sessions.find((s) => s.id === currentId) ?? null,
    [sessions, currentId],
  );
  const segments = current?.segments ?? [];

  const patchSession = useCallback((id: string, fn: (s: StoredSession) => StoredSession) => {
    setSessions((list) => list.map((s) => (s.id === id ? fn(s) : s)));
  }, []);

  const appendTurn = useCallback(
    (sessionId: string, turn: AnswerTurn) => {
      patchSession(sessionId, (s) => {
        const turns = [...s.turns, turn];
        return { ...s, turns: turns.length > MAX_TURNS ? turns.slice(turns.length - MAX_TURNS) : turns };
      });
    },
    [patchSession],
  );

  const buildHistory = useCallback((): { role: 'user' | 'assistant'; content: string }[] => {
    const s = sessionsRef.current.find((x) => x.id === currentIdRef.current);
    if (!s) return [];
    return buildTurnHistory(s.turns, HISTORY_TURNS);
  }, []);

  /** current session's dual-slot material (resume / JD / rolling memo) */
  const currentMaterial = useCallback((): { resume?: string; jd?: string; memo?: string } => {
    const s = sessionsRef.current.find((x) => x.id === currentIdRef.current);
    return {
      resume: s?.resumeText || undefined,
      jd: s?.jdText || undefined,
      memo: s?.memo || undefined,
    };
  }, []);

  /** P1-6: ask main to warm the DeepSeek prefix cache for the current material */
  const prewarm = useCallback(
    (immediate: boolean) => {
      const m = currentMaterial();
      window.mc.prewarm({ resume: m.resume, jd: m.jd, immediate });
    },
    [currentMaterial],
  );

  // P1-5: rolling memo — fold each finished Q&A in asynchronously, one update
  // at a time per session (promise chain), never on the answer critical path
  const memoChain = useRef(new Map<string, Promise<void>>());
  const enqueueMemoUpdate = useCallback(
    (sid: string, question: string, answer: string) => {
      if (!question.trim() || !answer.trim()) return;
      const prev = memoChain.current.get(sid) ?? Promise.resolve();
      const next = prev
        .then(async () => {
          if (!sessionsRef.current.some((x) => x.id === sid)) return;
          const old = sessionsRef.current.find((x) => x.id === sid)?.memo ?? '';
          const memo = await window.mc.memoUpdate({ memo: old, question, answer, sessionId: sid });
          // Session may have been deleted while the memo LLM was running
          if (memo && sessionsRef.current.some((x) => x.id === sid)) {
            patchSession(sid, (s) => ({ ...s, memo }));
          }
        })
        .catch(() => {});
      memoChain.current.set(sid, next);
    },
    [patchSession],
  );

  /** auto-name a session from its first real question (once) */
  const maybeTitle = useCallback(
    (sid: string, text?: string) => {
      if (!text?.trim()) return;
      patchSession(sid, (s) =>
        s.titled ? s : { ...s, name: deriveName(text, tRef.current.app.newSession), titled: true },
      );
    },
    [patchSession],
  );

  /**
   * Ask and return the requestId, so a speculative ask can be cancelled and
   * re-keyed later. `replaceTurnId` reuses the existing row instead of appending
   * a second one — a retract-then-reask must not look like two answers.
   */
  const askLlm = useCallback(
    (
      mode: 'segment' | 'continuous' | 'free' | 'translate',
      text?: string,
      replaceTurnId?: string,
    ): string => {
      const sid = currentIdRef.current;
      const requestId = uid('req');
      if (!sid) return requestId;
      const segs = sessionsRef.current.find((x) => x.id === sid)?.segments ?? [];
      // continuous-mode 提图判断和投机重发都会显式传问题：主进程据此打标，
      // 而不是把 turn 标签写成一条恒定的「对方最新发言」
      let question = text;
      let questionEndTs: number | undefined;
      if (mode === 'continuous') {
        for (let i = segs.length - 1; i >= 0; i--) {
          if ((segs[i].speaker ?? 'them') === 'them') {
            questionEndTs = segs[i].endTs;
            if (!question) question = segs[i].text;
            let bMap = turnBubbleRef.current.get(sid);
            if (!bMap) {
              bMap = new Map();
              turnBubbleRef.current.set(sid, bMap);
            }
            bMap.set(segs[i].id, requestId);
            break;
          }
        }
      }
      const label = question ?? (mode === 'continuous' ? tRef.current.app.latestRemark : '');
      const turn: AnswerTurn = { id: requestId, kind: mode, label, text: '', status: 'streaming' };
      if (replaceTurnId) {
        patchSession(sid, (s) => ({
          ...s,
          turns: s.turns.map((t) =>
            t.id === replaceTurnId
              ? {
                  ...turn,
                  // a merged ask keeps the interrupted answer's position in the list
                  reasoning: undefined,
                  qa: undefined,
                  web: undefined,
                  webSup: undefined,
                  webPending: false,
                  error: undefined,
                }
              : t,
          ),
        }));
      } else {
        appendTurn(sid, turn);
      }
      if (questionEndTs) speechEndRef.current.set(requestId, questionEndTs);
      if (mode === 'segment' || mode === 'free') maybeTitle(sid, text);
      const material = mode === 'translate' ? {} : currentMaterial();
      const payload: LlmAskPayload = {
        requestId,
        mode,
        question: mode === 'free' ? undefined : question,
        freeQuestion: mode === 'free' ? text : undefined,
        recentTranscript: segs.slice(-30).map((s) => s.text),
        recentSpeakers: segs.slice(-30).map((s) => s.speaker ?? 'them'),
        answerLang: answerLangRef.current,
        history: mode === 'translate' ? undefined : buildHistory(),
        // upgrade P0: scope RAG retrieval to this session's material
        sessionId: sid,
        ...material,
      };
      window.mc.llmAsk(payload);
      return requestId;
    },
    [appendTurn, buildHistory, currentMaterial, maybeTitle, patchSession],
  );
  // The global answer hotkey is wired in the deps-free mount effect below, so it
  // has to reach the freshest askLlm through a ref rather than close over one.
  const askLlmRef = useRef(askLlm);
  useEffect(() => {
    askLlmRef.current = askLlm;
  }, [askLlm]);

  /** pipeline-latency ②: the mount-scoped ASR handler must see the LIVE mode
   * flag, not the one captured at mount */
  const continuousRef = useRef(continuous);
  useEffect(() => {
    continuousRef.current = continuous;
  }, [continuous]);

  // P0-1: hand the speculative-ask counters to main once a minute, so the
  // diagnostics report can show fired / retract-rate without a per-event IPC.
  // Aggregate counts only — nothing that identifies a question leaves here.
  useEffect(() => {
    const push = (): void => window.mc.reportSpecAskStats(specAskStats());
    const timer = setInterval(push, 60_000);
    return () => {
      clearInterval(timer);
      push(); // a report opened right after a meeting must see the final tally
    };
  }, []);

  /** 整屏截屏问答 (main-initiated exam events mirrored here): requestId → the
   * session the turn was created in, so a session switch mid-answer cannot
   * strand the streaming text on the wrong session */
  const shotSidRef = useRef(new Map<string, string>());

  const askShot = useCallback(
    (question: string, imageDataUrl?: string) => {
      const sid = currentIdRef.current;
      if (!sid) return;
      const requestId = uid('shot');
      appendTurn(sid, {
        id: requestId,
        kind: 'vision',
        label: question || tRef.current.app.readShot,
        text: '',
        status: 'streaming',
      });
      maybeTitle(sid, question || tRef.current.app.shotQuestion);
      const m = currentMaterial();
      const background = [m.resume, m.jd].filter(Boolean).join('\n\n') || undefined;
      window.mc.shotAsk({ requestId, question, background, imageDataUrl });
    },
    [appendTurn, currentMaterial, maybeTitle],
  );

  /** region screenshot flow (📷 button or hotkey): drag a region, then ask */
  const doRegionShot = useCallback(async () => {
    const img = await window.mc.pickRegion();
    if (img) askShot('', img);
  }, [askShot]);

  // ---- boot: load settings + sessions ----
  useEffect(() => {
    void window.mc.getSettings().then((s) => {
      setSettings(s);
      answerLangRef.current = s.llm.answerLang;
    });
    void window.mc.loadSessions().then((f) => {
      if (f.sessions.length) {
        // heal legacy duplicate segment ids (worker counter used to reset per
        // engine rebuild — translations then landed on multiple bubbles)
        setSessions(
          f.sessions.map((s) =>
            migrateKbSlots(
              {
                ...s,
                segments: reindexSegments(s.segments ?? []),
                // ③ webPending is a runtime-only flag: a persisted stale
                // 'searching' after a restart would be a lie
                turns: (s.turns ?? []).map((tu) => ({ ...tu, webPending: undefined })),
              },
              tRef.current.app.legacyKbName,
            ),
          ),
        );
        setCurrentId(f.currentId && f.sessions.some((s) => s.id === f.currentId) ? f.currentId : f.sessions[0].id);
      } else {
        const s = newSession(tRef.current.app.sessionN(1));
        setSessions([s]);
        setCurrentId(s.id);
      }
      loaded.current = true;
    });

    const handleAsrEvent = (ev: AsrEvent) => {
      if (ev.kind === 'ready') {
        setAsr((s) => ({ ...s, phase: 'ready', ep: ev.ep, gpuSuspect: ev.gpuSuspect, workerState: 'listening' }));
      } else if (ev.kind === 'status') {
        setAsr((s) => ({ ...s, workerState: ev.state }));
      } else if (ev.kind === 'error') {
        setAsr((s) => ({ ...s, phase: ev.fatal ? 'error' : s.phase, lastError: ev.message }));
      } else if (ev.kind === 'partial') {
        setPartials((p) => ({ ...p, [ev.speaker]: ev.text }));
        // ②: warm the RAG cache while the line is still being spoken
        if (continuousRef.current && ev.speaker === 'them') {
          const sid = currentIdRef.current;
          const cur = sid ? sessionsRef.current.find((x) => x.id === sid) : undefined;
          window.mc.speculate({
            text: ev.text,
            sessionId: sid || undefined,
            history: cur ? buildTurnHistory(cur.turns, HISTORY_TURNS) : undefined,
          });
        }
      } else if (ev.kind === 'segment') {
        setPartials((p) => ({ ...p, [ev.speaker]: undefined })); // final replaces the live partial
        const e2eMs = Date.now() - ev.timings.speechEndTs;
        const inferMs = ev.timings.inferEndTs - ev.timings.inferStartTs;
        e2eSamples.current.push(e2eMs);
        if (e2eSamples.current.length > 200) e2eSamples.current.shift();
        setHud((s) => ({
          ...s,
          lastE2eMs: e2eMs,
          lastInferMs: inferMs,
          p50: percentile(e2eSamples.current, 50),
          p95: percentile(e2eSamples.current, 95),
          count: e2eSamples.current.length,
        }));
        const sid = currentIdRef.current;
        setSessions((list) =>
          list.map((s) => {
            if (s.id !== sid) return s;
            const segs = appendSegment(s.segments ?? [], {
              // NOT ev.id: the worker counter resets per engine rebuild,
              // duplicating ids inside a persisted session
              id: nextSegmentId(s.segments ?? []),
              text: ev.text,
              lang: ev.lang,
              speaker: ev.speaker,
              // speculative answering needs the VAD's own verdict on
              // whether this line can still grow
              reason: ev.reason,
              startTs: ev.timings.speechStartTs,
              endTs: ev.timings.speechEndTs,
              e2eMs,
              inferMs,
            });
            // P2: remember where this worker segment landed (the last bubble is
            // right whether it was merged into the previous one or appended)
            if (sid) {
              let origins = segOriginsRef.current.get(sid);
              if (!origins) {
                origins = new Map();
                segOriginsRef.current.set(sid, origins);
              }
              recordSegmentOrigin(origins, ev.id, segs, ev.text);
            }
            return { ...s, segments: segs };
          }),
        );
      } else if (ev.kind === 'segment-revised') {
        // P2: an async LLM correction came back. Replace the first occurrence
        // of the old segment text in its bubble; if the bubble cannot be found
        // (merged/edited/session switched) silently skip — a wrong bubble must
        // never be rewritten.
        const sid = currentIdRef.current;
        const origins = sid ? segOriginsRef.current.get(sid) : undefined;
        if (sid && origins) {
          // Supersede semantics for the answer built on the misheard question:
          //  - always update the turn label so buildHistory() sees the corrected text;
          //  - ONLY re-ask when nothing has been rendered yet (still streaming with
          //    empty text) — once the user is reading an answer we never retract it.
          const bubbleId = origins.get(ev.id)?.bubbleId;
          const cur = sessionsRef.current.find((s) => s.id === sid);
          let labelTargetId: string | undefined;
          let correctedLabel = '';
          let reaskFromId: string | undefined;
          if (cur) {
            const mappedTurnId = bubbleId !== undefined ? turnBubbleRef.current.get(sid)?.get(bubbleId) : undefined;
            const target =
              (mappedTurnId ? cur.turns.find((t) => t.id === mappedTurnId) : undefined) ??
              [...cur.turns]
                .reverse()
                .find(
                  (t) =>
                    t.kind === 'continuous' &&
                    !!t.label &&
                    t.label !== ev.before &&
                    ev.before.length >= 2 &&
                    (t.label === ev.before || t.label.includes(ev.before)),
                ) ??
              [...cur.turns].reverse().find((t) => t.kind === 'continuous' && t.label === ev.before);
            const revSegs = applySegmentRevision(cur.segments ?? [], origins, {
              id: ev.id,
              before: ev.before,
              after: ev.after,
            });
            const bubbleText =
              bubbleId !== undefined ? revSegs?.find((b) => b.id === bubbleId)?.text : undefined;
            correctedLabel = bubbleText ?? afterFallbackLabel(target?.label ?? '', ev.before, ev.after);
            if (target && target.kind === 'continuous' && correctedLabel && correctedLabel !== target.label) {
              labelTargetId = target.id;
              if (target.status === 'streaming' && !target.text && ev.after.trim()) {
                reaskFromId = target.id;
                window.mc.llmCancel(target.id);
                speechEndRef.current.delete(target.id);
              }
            }
          }
          setSessions((list) =>
            list.map((s) => {
              if (s.id !== sid) return s;
              const revised = applySegmentRevision(s.segments ?? [], origins, {
                id: ev.id,
                before: ev.before,
                after: ev.after,
              });
              const nextTurns = labelTargetId
                ? s.turns.map((t) => (t.id === labelTargetId ? { ...t, label: correctedLabel } : t))
                : s.turns;
              return revised || nextTurns !== s.turns
                ? { ...s, ...(revised ? { segments: revised } : {}), turns: nextTurns }
                : s;
            }),
          );
          if (reaskFromId && correctedLabel.trim()) {
            const newReq = askLlmRef.current('continuous', correctedLabel, reaskFromId);
            inFlightRef.current = startInFlight(newReq, correctedLabel, Date.now());
          }
        }
      }
    };
    const off = window.mc.onAsrEvent(handleAsrEvent);
    // instant-ready cloud engines emit ready/status BEFORE this subscription
    // exists — pull the last ones so the UI never sticks at "模型加载中"
    void window.mc.asrReplay().then(({ ready, status }) => {
      if (ready) handleAsrEvent(ready);
      if (status) handleAsrEvent(status);
    });

    const offLlm = window.mc.onLlmEvent((ev) => {
      // a settled ask can never be retracted, so it stops being mergeable
      if (ev.kind === 'done' || ev.kind === 'error') {
        inFlightRef.current = clearInFlight(inFlightRef.current, ev.requestId);
      }
      // ④: the very first delta of a continuous answer is the number that
      // matters — everything before it (ASR, debounce, gate, retrieve) was silence
      if (ev.kind === 'delta') {
        // once it is on screen, retracting it would blank an answer being read
        inFlightRef.current = markStreamed(inFlightRef.current, ev.requestId);
        const start = speechEndRef.current.get(ev.requestId);
        if (start !== undefined) {
          speechEndRef.current.delete(ev.requestId);
          const ftMs = Date.now() - start;
          const arr = ftSamples.current;
          arr.push(ftMs);
          if (arr.length > 200) arr.shift();
          setHud((s) => ({ ...s, lastFtMs: ftMs, ftP50: percentile(arr, 50), ftP95: percentile(arr, 95) }));
        }
      }
      // updateTurnInSessions returns original array/session references when
      // nothing matches or the turn was already cancelled by the user, so late
      // deltas never revive a cancelled card or re-render unrelated cards.
      setSessions((list) =>
        updateTurnInSessions(list, ev.requestId, (t) => {
          if (ev.kind === 'delta') return { ...t, text: t.text + ev.text };
          if (ev.kind === 'reasoning') return { ...t, reasoning: (t.reasoning ?? '') + ev.text };
          if (ev.kind === 'done') {
            return {
              ...t,
              text: ev.text || t.text,
              status: 'done',
              partial: ev.partial || undefined,
              warning: ev.warning,
            };
          }
          if (ev.kind === 'web') return { ...t, web: ev.sources };
          if (ev.kind === 'web-pending') return { ...t, webPending: true };
          if (ev.kind === 'web-sup') return { ...t, webSup: ev.text, webPending: false };
          if (ev.kind === 'web-done') return { ...t, webPending: false };
          return { ...t, status: 'error', error: ev.message, webPending: false };
        }),
      );
      // upgrade P1: rolling prefix-cache hit rate over the last 10 answers
      if (ev.kind === 'done' && ev.usage) {
        const { promptCacheHit: hit, promptCacheMiss: miss } = ev.usage;
        if (typeof hit === 'number' || typeof miss === 'number') {
          const arr = cacheWindowRef.current;
          arr.push({ hit: hit ?? 0, miss: miss ?? 0 });
          if (arr.length > 10) arr.shift();
          const th = arr.reduce((s, x) => s + x.hit, 0);
          const tm = arr.reduce((s, x) => s + x.miss, 0);
          setCacheHitRate(th + tm > 0 ? Math.round((th / (th + tm)) * 100) : null);
        }
      }
      // fold finished ANSWER turns into the session memo (async, off-path);
      // translate/vision turns are not interview Q&A
      if (ev.kind === 'done' && !ev.partial) {
        const s = sessionsRef.current.find((x) => x.turns.some((t) => t.id === ev.requestId));
        const t = s?.turns.find((x) => x.id === ev.requestId);
        if (s && t && t.status !== 'cancelled' && (t.kind === 'segment' || t.kind === 'continuous' || t.kind === 'free')) {
          enqueueMemoUpdate(s.id, t.label, ev.text || t.text);
        }
      }
    });

    const offShot = window.mc.onShotHotkey(() => void doRegionShot());
    // 整屏截屏问答: main mirrors its shot pipeline here (every event on this
    // channel is shot-originated). stage/note/bank/ambiguous belong to the
    // exam window's UI; the prompt surface keeps the question + answer turn.
    const offExamShot = window.mc.onExamEvent((ev: ExamEvent) => {
      const patchTurn = (fn: (t: StoredSession['turns'][number]) => StoredSession['turns'][number]): void => {
        const sid = shotSidRef.current.get(ev.requestId);
        if (!sid) return;
        setSessions((list) =>
          list.map((s) =>
            s.id !== sid
              ? s
              : { ...s, turns: s.turns.map((t) => (t.id === ev.requestId ? fn(t) : t)) },
          ),
        );
      };
      if (ev.kind === 'begin') {
        const sid = currentIdRef.current;
        if (!sid) return;
        shotSidRef.current.set(ev.requestId, sid);
        appendTurn(sid, {
          id: ev.requestId,
          kind: 'vision',
          label: tRef.current.app.shotAuto,
          text: '',
          status: 'streaming',
        });
        return;
      }
      if (ev.kind === 'question') patchTurn((t) => ({ ...t, label: ev.text }));
      else if (ev.kind === 'delta') patchTurn((t) => ({ ...t, text: t.text + ev.text }));
      else if (ev.kind === 'done') {
        patchTurn((t) => ({ ...t, text: ev.text || t.text, status: 'done' }));
        shotSidRef.current.delete(ev.requestId);
      } else if (ev.kind === 'error') {
        patchTurn((t) => ({ ...t, status: 'error', error: ev.message }));
        shotSidRef.current.delete(ev.requestId);
      }
    });
    // 双屏: the window is hidden, so the only way to ask about what was just
    // said is this key. 'continuous' already resolves the other party's latest
    // line, which is exactly what ⚡答 on a bubble does.
    const offAnswer = window.mc.onAnswerHotkey(() => askLlmRef.current('continuous'));
    // A phone connected: hand the display over. Transcription and answering run
    // in the main process, so hiding this window costs the phone nothing.
    const offConnected = window.mc.onCompanionConnected(() => window.mc.hide());

    window.__mcAutoStart = () => void startCapture();
    // visual-QA hooks (MC_MAIN_SHOT in electron/main.ts): open a panel from the
    // main process so it can be screenshotted
    window.__mcOpenSettings = () => setOpenPanel({ view: 'settings', tab: 'model' });
    window.__mcOpenHelp = () => setOpenPanel({ view: 'help' });
    window.__mcOpenKnowledge = () => setOpenPanel({ view: 'settings', tab: 'knowledge' });
    window.__mcOpenGeneral = () => setOpenPanel({ view: 'settings', tab: 'general' });
    return () => {
      off();
      offLlm();
      offExamShot();
      offShot();
      offAnswer();
      offConnected();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- persist sessions: fixed-cadence while streaming, debounced when idle ----
  const latestSaveRef = useRef({ sessions, currentId });
  latestSaveRef.current = { sessions, currentId };
  const anyTurnStreaming = useMemo(
    () => sessions.some((s) => s.turns.some((t) => t.status === 'streaming')),
    [sessions],
  );
  useEffect(() => {
    if (!loaded.current || !anyTurnStreaming) return;
    const iv = setInterval(() => {
      window.mc.saveSessions(latestSaveRef.current);
    }, PERSIST_STREAM_INTERVAL_MS);
    return () => clearInterval(iv);
  }, [anyTurnStreaming]);
  useEffect(() => {
    if (!loaded.current || anyTurnStreaming) return;
    const t = setTimeout(() => window.mc.saveSessions({ sessions, currentId }), PERSIST_IDLE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [sessions, currentId, anyTurnStreaming]);
  useEffect(() => {
    const flushNow = (): void => window.mc.saveSessions(latestSaveRef.current);
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
    };
  }, []);

  // ---- apply UI theme + answer font scale to the document root ----
  useEffect(() => {
    const ui = settings?.ui;
    if (!ui) return;
    document.documentElement.dataset.fontScale = ui.fontScale ?? 'medium';
    // ⑧ the slider writes this same property live while dragging; this effect
    // is what restores it after a reload or a settings save. On Linux the window
    // itself is opaque, so any alpha below 1 would just darken the panel without
    // letting the desktop through — pin it to 1 and let the CSS square off the
    // corners instead of leaving a rounded panel floating on a square window.
    const canAlpha = ui.overlayAlpha !== false;
    document.documentElement.dataset.overlayAlpha = canAlpha ? '1' : '0';
    document.documentElement.style.setProperty('--panel-alpha', String(canAlpha ? ui.panelAlpha : 1));
    const apply = () => {
      const mode = ui.theme ?? 'dark';
      const dark =
        mode === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : mode === 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    if ((ui.theme ?? 'dark') !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings]);

  // auto-dismiss the KB parse notice
  useEffect(() => {
    if (!kbNotice) return;
    const t = setTimeout(() => setKbNotice(null), 8000);
    return () => clearTimeout(t);
  }, [kbNotice]);

  // upgrade P0: embed worker state for the status-bar chip (pull + push)
  useEffect(() => {
    let alive = true;
    void window.mc
      .ragStatus()
      .then((s) => alive && setRagState(s.enabled ? s.state : 'off'))
      .catch(() => {});
    const off = window.mc.onRagStatus((s) => setRagState(s.enabled ? s.state : 'off'));
    return () => {
      alive = false;
      off();
    };
  }, []);

  // switching sessions swaps the material → prefix dirty (reheats if capturing)
  useEffect(() => {
    if (!loaded.current || !currentId) return;
    prewarm(false);
  }, [currentId, prewarm]);

  // Continuous mode answers only the OTHER party's lines. Two schedules share
  // this path: the status-quo collapse window, and — opt-in — speculative send
  // with retraction, which buys back the ~1100 ms by discarding a request
  // instead of delaying the ask. Rules and their reasoning: shared/speculativeAsk.ts.
  const lastSeg = segments.length ? segments[segments.length - 1] : null;
  const answeredRef = useRef<number>(-1);
  /** the speculative ask that may still be retracted and re-asked, merged */
  const inFlightRef = useRef<InFlightAsk | null>(null);
  useEffect(() => {
    if (!continuous || !lastSeg) return;
    if ((lastSeg.speaker ?? 'them') !== 'them') return; // ignore my own voice
    if (answeredRef.current === lastSeg.id) return; // this line is already handled
    const speculative = !!settingsRef.current?.llm.speculativeAsk;
    const plan = planAsk({
      speculative,
      reason: lastSeg.reason,
      line: lastSeg.text,
      inFlight: inFlightRef.current,
      now: Date.now(),
    });
    recordSpecAskEvent(plan.action);
    if (plan.action === 'skip') return; // greeting / fragment / logistics ask

    if (plan.action === 'fire' || plan.action === 'replace') {
      const interrupted = plan.action === 'replace' ? inFlightRef.current : null;
      const question = plan.action === 'fire' ? lastSeg.text : plan.merged;
      if (interrupted) {
        window.mc.llmCancel(interrupted.requestId);
        // its first-delta measurement can never fire now
        speechEndRef.current.delete(interrupted.requestId);
      }
      answeredRef.current = lastSeg.id;
      const requestId = askLlmRef.current('continuous', question, interrupted?.requestId);
      inFlightRef.current = startInFlight(
        requestId,
        question,
        Date.now(),
        interrupted ? interrupted.retracts + 1 : 0,
      );
      console.log(
        `[spec-ask] ${interrupted ? `replaced (retract #${inFlightRef.current.retracts})` : 'fired'}: "${question.slice(0, 24)}"`,
      );
      return;
    }

    let cancelled = false;
    const fire = (): void => {
      if (cancelled || answeredRef.current === lastSeg.id) return;
      answeredRef.current = lastSeg.id;
      const requestId = askLlmRef.current('continuous');
      if (speculative) {
        inFlightRef.current = startInFlight(requestId, lastSeg.text, Date.now());
      }
    };
    // obvious ask → answer at debounce expiry straight away; ambiguous → the
    // gate call is already in flight (started with the debounce), and a gate
    // that somehow failed falls back to answering, exactly as before
    const gateP: Promise<{ verdict: 'answer' | 'skip' }> | undefined = plan.gate
      ? undefined
      : window.mc
          .gate({
            requestId: `gate-${lastSeg.id}`,
            line: lastSeg.text,
            recent: segments.slice(-6).map((s) => s.text),
          })
          .catch(() => ({ verdict: 'answer' as const }));
    const timer = setTimeout(() => {
      if (!gateP) fire();
      else void gateP.then((g) => { if (g.verdict === 'answer') fire(); });
    }, debounceWindowFor(plan.gate));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continuous, lastSeg?.id, lastSeg?.endTs]);

  // Who records 对方: the main process (Windows WASAPI module, Linux PipeWire
  // monitor tap), the renderer's getDisplayMedia loopback (Windows Web Audio),
  // or a plain input device (macOS always, Linux when the tap is unavailable).
  const themSource = useCallback(
    () =>
      themSourceFor({
        platform: window.mc.platform,
        captureBackend: settingsRef.current?.audio.captureBackend,
        mainLoopbackAvailable:
          (settingsRef.current?.systemLoopback.available ?? false) && !nativeFallbackRef.current,
      }),
    [],
  );

  const startCapture = useCallback(async () => {
    const source = themSource();
    const cap = source === 'input-device' ? themInputRef.current! : loopbackRef.current!;
    if (cap.running || nativeActiveRef.current) return;
    try {
      if (source === 'input-device') {
        const deviceId = settingsRef.current?.audio.themDeviceId;
        // Linux has no loopback API at all, so an empty pick here would mean
        // recording the local microphone as if it were the remote party —
        // wrong channel, and wrong audio in the transcript. Refuse instead.
        if (window.mc.platform === 'linux' && !deviceId) {
          setAsr((s) => ({ ...s, lastError: tRef.current.app.linuxNoLoopback }));
          return;
        }
        await themInputRef.current!.start(
          deviceId,
          (buf, ts) => window.mc.sendPcm(buf, ts, 'them'),
          { audioProcessing: false },
        );
        void listMics().then(setMics).catch(() => undefined);
      } else if (source === 'main-process') {
        // upgrade P1.5: main-process loopback. Failures push a
        // nativeCaptureError → the fallback below starts Web Audio instead.
        nativeActiveRef.current = true;
        window.mc.nativeCaptureStart(settingsRef.current?.audio.themDeviceId);
      } else {
        await loopbackRef.current!.start((buf, ts) => window.mc.sendPcm(buf, ts, 'them'));
      }
      window.mc.captureStarted();
      setCapturing(true);
      prewarm(true); // ▶ = the meeting starts — build the KV prefix cache now
    } catch (e) {
      setAsr((s) => ({ ...s, lastError: tRef.current.app.captureStartFail((e as Error).message) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopCapture = useCallback(async () => {
    if (nativeActiveRef.current) {
      window.mc.nativeCaptureStop();
      nativeActiveRef.current = false;
    } else {
      const cap =
        themSource() === 'input-device' ? themInputRef.current! : loopbackRef.current!;
      await cap.stop();
    }
    window.mc.captureStopped();
    setCapturing(false);
  }, []);

  // upgrade P1.5: native loopback failed (artifact missing / device gone) →
  // transparently restart on the renderer Web Audio path
  const nativeFallbackRef = useRef(false);
  const startCaptureRef = useRef(startCapture);
  useEffect(() => {
    startCaptureRef.current = startCapture;
  }, [startCapture]);
  useEffect(() => {
    return window.mc.onNativeCaptureError((message) => {
      if (!nativeActiveRef.current) return;
      nativeActiveRef.current = false;
      nativeFallbackRef.current = true;
      console.warn('[native-audio] falling back to Web Audio:', message);
      setAsr((s) => ({ ...s, lastError: tRef.current.app.nativeFallback(message) }));
      window.mc.captureStopped();
      void startCaptureRef.current();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- ⑦ remote control from a paired phone ----
  const capturingRef = useRef(capturing);
  useEffect(() => {
    capturingRef.current = capturing;
    // Main has no way to observe 连续回答 — it lives in this component only. Without
    // the report the phone's ⚡ chip never matches the desktop's.
    window.mc.companionContinuous(continuous);
  }, [capturing, continuous]);

  useEffect(() => {
    const offCapture = window.mc.onCtlCapture((on) => {
      // The switch names a state, not an action: a chip that is stale on the phone
      // must not stop a capture that is already stopped.
      if (on === capturingRef.current) return;
      void (on ? startCapture() : stopCapture());
    });
    const offContinuous = window.mc.onCtlContinuous(setContinuous);
    const offAsk = window.mc.onCtlAsk((text) => askLlmRef.current('free', text));
    return () => {
      offCapture();
      offContinuous();
      offAsk();
    };
  }, [startCapture, stopCapture]);

  // 🎤 独立麦克风采集：只转麦克风(我)，与系统声音互不影响，按钮直接控制起停
  const toggleMicCapture = useCallback(async () => {
    const mic = micRef.current!;
    if (mic.running) {
      await mic.stop();
      setMicActive(false);
      return;
    }
    try {
      await mic.start(settings?.audio.micDeviceId, (buf, ts) => window.mc.sendPcm(buf, ts, 'me'));
      setMicActive(true);
      if (mics.length === 0) void listMics().then(setMics);
    } catch (e) {
      setAsr((s) => ({ ...s, lastError: tRef.current.app.micStartFail((e as Error).message) }));
    }
  }, [settings, mics]);

  const setSeg = useCallback(
    (segId: number, patch: Partial<TranscriptSegment>) => {
      const sid = currentIdRef.current;
      setSessions((list) =>
        list.map((s) =>
          s.id === sid
            ? { ...s, segments: (s.segments ?? []).map((g) => (g.id === segId ? { ...g, ...patch } : g)) }
            : s,
        ),
      );
    },
    [],
  );

  /** P2: one-click restore of a bubble the async corrector rewrote */
  const revertSegment = useCallback((segId: number) => {
    const sid = currentIdRef.current;
    if (!sid) return;
    setSessions((list) =>
      list.map((s) => {
        if (s.id !== sid) return s;
        const reverted = revertSegmentRevision(s.segments ?? [], segId);
        return reverted ? { ...s, segments: reverted } : s;
      }),
    );
  }, []);

  const translateSegment = useCallback(
    (seg: TranscriptSegment) => {
      if (seg.translating) return; // re-translating an already-translated bubble is allowed
      setSeg(seg.id, { translating: true });
      window.mc
        .translate(seg.text)
        .then((zh) => setSeg(seg.id, { translation: zh, translating: false }))
        .catch(() => setSeg(seg.id, { translation: tRef.current.app.translateFail, translating: false }));
    },
    [setSeg],
  );

  const toggleStealth = useCallback(async () => {
    if (!settings) return;
    const on = await window.mc.setStealth(!settings.ui.stealth);
    setSettings({ ...settings, ui: { ...settings.ui, stealth: on } });
  }, [settings]);

  /**
   * 单屏 ⇄ 双屏. Dual means the phone becomes the display: the LAN bridge
   * starts, the QR window comes up, and 持续答 switches on — because with the
   * overlay out of the way the per-line ⚡答 button is unreachable, and a
   * display that can only show the other party's words is half a feature.
   * Stealth rides along for the same reason the whole mode exists: nothing on
   * this screen should end up in a shared capture.
   */
  const switchMode = useCallback(
    async (next: boolean) => {
      if (!settings) return;
      if (next === settings.companion.enabled) {
        // already in it — re-raise the QR rather than appearing to do nothing
        if (next) void window.mc.openConnect();
        return;
      }
      const updated = await window.mc.setSettings({
        companion: { enabled: next },
        ...(next ? { ui: { stealth: true } } : {}),
      });
      setSettings(updated);
      if (next) setContinuous(true);
    },
    [settings],
  );

  const dual = !!settings?.companion?.enabled;
  /** one settings write per rail-divider drag (pointerup), not per frame */
  const persistRailSplit = useCallback(async (ratio: number) => {
    const updated = await window.mc.setSettings({ ui: { railSplit: ratio } });
    setSettings(updated);
  }, []);
  /** ②: the answer-history fold is a preference, not per-session state */
  const persistHistoryOpen = useCallback(async (open: boolean) => {
    const updated = await window.mc.setSettings({ ui: { answerHistoryOpen: open } });
    setSettings(updated);
  }, []);
  /** ⑧ ◐ slider: preview every frame on the root style, persist once per drag */
  const livePanelAlpha = useCallback((v: number) => {
    document.documentElement.style.setProperty('--panel-alpha', String(v));
  }, []);
  const commitPanelAlpha = useCallback(async (v: number) => {
    const updated = await window.mc.setSettings({ ui: { panelAlpha: v } });
    setSettings(updated);
  }, []);
  /** how many phones are receiving right now — polled only while 双屏 is on */
  const [cOnline, setCOnline] = useState(0);
  useEffect(() => {
    if (!dual) {
      setCOnline(0);
      return;
    }
    let dead = false;
    const tick = async (): Promise<void> => {
      try {
        const s = await window.mc.companionState();
        if (!dead) setCOnline(s.devices.filter((d) => d.online).length);
      } catch {
        /* main is not answering; the count just stays put */
      }
    };
    void tick();
    const iv = setInterval(() => void tick(), 3000);
    return () => {
      dead = true;
      clearInterval(iv);
    };
  }, [dual]);

  const toggleAnswerLang = useCallback(async () => {
    if (!settings) return;
    const next: AnswerLang = settings.llm.answerLang === 'chinese' ? 'english' : 'chinese';
    answerLangRef.current = next;
    const updated = await window.mc.setSettings({ llm: { answerLang: next } });
    setSettings(updated);
    answerLangRef.current = updated.llm.answerLang;
    prewarm(false); // lang is part of the stable prefix → mark dirty / reheat
  }, [settings, prewarm]);

  /** 🎚 回答风格 popover: one narrow patch per pick. These layers ride the stable
   * prompt prefix, so main re-warms the provider cache on the same write. */
  const pickAnswerStyle = useCallback(
    async (pick: AnswerStylePick) => {
      const updated = await window.mc.setSettings({ llm: pick });
      setSettings(updated);
      prewarm(false);
    },
    [prewarm],
  );

  const toggleAnswerModel = useCallback(async () => {
    if (!settings) return;
    const updated = await window.mc.setSettings({ llm: { answerWithVision: !settings.llm.answerWithVision } });
    setSettings(updated);
  }, [settings]);

  const selectMic = useCallback(
    async (deviceId: string) => {
      const updated = await window.mc.setSettings({ audio: { micDeviceId: deviceId || undefined } });
      setSettings(updated);
      // if the mic is currently on, restart it on the newly chosen device
      const mic = micRef.current!;
      if (mic.running) {
        await mic.stop();
        await mic
          .start(deviceId || undefined, (buf, ts) => window.mc.sendPcm(buf, ts, 'me'))
          .catch(() => setMicActive(false));
      }
    },
    [],
  );

  const selectThemInput = useCallback(async (deviceId: string) => {
    const updated = await window.mc.setSettings({ audio: { themDeviceId: deviceId || undefined } });
    setSettings(updated);
    settingsRef.current = updated;
    const input = themInputRef.current!;
    if (input.running) {
      await input.stop();
      await input
        .start(
          deviceId || undefined,
          (buf, ts) => window.mc.sendPcm(buf, ts, 'them'),
          { audioProcessing: false },
        )
        .catch((e) => {
          window.mc.captureStopped();
          setCapturing(false);
          setAsr((s) => ({ ...s, lastError: tRef.current.app.themInputSwitchFail((e as Error).message) }));
        });
    }
  }, []);

  const clearTranscript = useCallback(() => {
    patchSession(currentIdRef.current, (s) => ({ ...s, segments: [] }));
  }, [patchSession]);

  const cancelTurn = useCallback((id: string) => {
    window.mc.llmCancel(id);
    if (inFlightRef.current?.requestId === id) inFlightRef.current = null;
    speechEndRef.current.delete(id);
    setSessions((list) =>
      updateTurnInSessions(list, id, (t) => ({
        ...t,
        status: 'cancelled',
        webPending: false,
      })),
    );
  }, []);

  const createSession = useCallback(() => {
    const s = newSession(tRef.current.app.sessionN(sessionsRef.current.length + 1));
    setSessions((list) => [...list, s]);
    setCurrentId(s.id);
  }, []);

  /**
   * Delete one conversation for good: the record in sessions.json, its turns
   * and transcript, and its vector material in main (resume/JD/facts —
   * otherwise a deleted interview keeps answering future questions). Reads the
   * refs instead of nesting setState calls (React updaters must stay pure).
   */
  const deleteSession = useCallback((id: string) => {
    const target = sessionsRef.current.find((s) => s.id === id);
    if (!target) return;
    if (!window.confirm(tRef.current.answer.deleteConfirm(target.name))) return;
    void window.mc.deleteSession(id).catch(() => {});
    const next = sessionsRef.current.filter((s) => s.id !== id);
    if (next.length === 0) {
      const fresh = newSession(tRef.current.app.sessionN(1));
      setSessions([fresh]);
      setCurrentId(fresh.id);
      return;
    }
    setSessions(next);
    if (currentIdRef.current === id) setCurrentId(next[0].id);
  }, []);

  const renameSession = useCallback(
    (id: string, name: string) => {
      patchSession(id, (s) => ({ ...s, name: name.trim() || s.name, titled: true }));
    },
    [patchSession],
  );

  /**
   * The install state is main's, never inferred here: read it once on mount and
   * keep it from every publish. A machine that cannot self-update gets an
   * `allowed: false` view, and the strip stays out of the layout entirely.
   */
  useEffect(() => {
    let alive = true;
    void window.mc.updaterGet().then((v) => {
      if (alive) setUpdaterView(v);
    });
    const off = window.mc.onUpdaterState((v) => {
      if (alive) setUpdaterView(v);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  /**
   * Tray menu -> renderer (Phase 4 §A). Main only forwards what it cannot do
   * itself, and it has already made the window visible. 开始/停止转写
   * deliberately runs the SAME code path as the title-bar button, readiness
   * gate included, so the two can never disagree. Re-subscribed whenever that
   * state changes — cheaper and less error-prone than a fistful of refs.
   */
  useEffect(() => {
    return window.mc.onTrayCommand(({ command }) => {
      switch (command) {
        case 'toggle-capture':
          if (capturing) void stopCapture();
          else if (asr.phase === 'ready') void startCapture();
          return;
        case 'new-session':
          createSession();
          return;
        case 'open-settings':
          setOpenPanel({ view: 'settings', tab: 'model' });
          return;
        case 'open-health':
          setOpenPanel({ view: 'settings', tab: 'health' });
          return;
        case 'open-help':
          setOpenPanel({ view: 'help' });
          return;
        case 'update-install':
          // main already made the window visible; the ask still needs the
          // in-window confirmation, which is the only thing that can install
          setInstallConfirm(true);
          return;
      }
    });
  }, [capturing, asr.phase, startCapture, stopCapture, createSession]);

  const pickKb = useCallback(
    async (slot: KbSlot) => {
      const sid = currentIdRef.current;
      const r = await window.mc.pickKnowledge(slot, sid ?? undefined);
      if (!r) return;
      if (!r.text.trim()) {
        // deterministic parsers return '' for scanned/image-only PDFs
        setKbNotice(tRef.current.app.kbNoText(r.name));
        return;
      }
      setKbNotice(null);
      patchSession(sid, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: r.name, resumeText: r.text }
          : { ...s, jdName: r.name, jdText: r.text },
      );
      // material changed → reheat the prefix cache with the fresh bytes;
      // patchSession is async (React state), so pass the new slots directly
      window.mc.prewarm({
        resume: slot === 'resume' ? r.text : currentMaterial().resume,
        jd: slot === 'jd' ? r.text : currentMaterial().jd,
        immediate: true,
      });
    },
    [patchSession, currentMaterial],
  );

  const clearKb = useCallback(
    (slot: KbSlot) => {
      const sid = currentIdRef.current;
      patchSession(sid, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: undefined, resumeText: undefined }
          : { ...s, jdName: undefined, jdText: undefined },
      );
      // the vector index has to forget the document too, including the prepared
      // answers parsed from it — otherwise a "removed" resume keeps answering
      void window.mc.dropKnowledgeSlot(slot, sid || undefined).catch(() => {});
      // prefix went stale; reheats now if capturing, else at the next ▶
      window.mc.prewarm({
        resume: slot === 'resume' ? undefined : currentMaterial().resume,
        jd: slot === 'jd' ? undefined : currentMaterial().jd,
      });
    },
    [patchSession, currentMaterial],
  );

  /** the v1 -> v2 migration marks hand-configured profiles; show the notice
   * once until the user dismisses it (persisted in onboarding state) */
  const showUpgradeNotice =
    !!settings &&
    settings.version === 2 &&
    settings.onboarding.completed &&
    !!settings.onboarding.migratedFromV1 &&
    !settings.onboarding.dismissedUpgradePrompt;

  const dismissUpgradeNotice = async () => {
    const onboarding = await window.mc.saveOnboardingProgress({ dismissedUpgradePrompt: true });
    setSettings((s) => (s ? { ...s, onboarding } : s));
  };

  const visionReady =
    !!settings?.llm.answerWithVision &&
    !!settings?.vision.baseUrl &&
    !!settings?.vision.model &&
    !!settings?.vision.apiKeySet;

  /**
   * One derivation for the status chips, the health panel and the answer
   * gating (shared/healthState.ts). A missing LLM key disables the answer
   * buttons with an explanation instead of letting every click produce the
   * same main-process error turn — but it never blocks transcription.
   */
  const health = useMemo(
    () => (settings ? deriveServiceHealth({ settings, asr, capturing }) : null),
    [settings, asr, capturing],
  );
  const answersReady = health?.answersAvailable ?? true;

  return (
    <I18nProvider lang={settings?.ui.lang}>
    <div className="app">
      <TitleBar
        capturing={capturing}
        asrReady={asr.phase === 'ready'}
        // 系统声音 vs 麦克风输入 — the tap decides the tooltip, not the OS name
        captureKind={themSource() === 'input-device' ? 'input' : 'loopback'}
        mics={mics}
        themDeviceId={settings?.audio.themDeviceId ?? ''}
        micDeviceId={settings?.audio.micDeviceId ?? ''}
        micActive={micActive}
        continuous={continuous}
        visionOn={!!settings?.llm.answerWithVision}
        answerLangEn={settings?.llm.answerLang === 'english'}
        stealth={!!settings?.ui.stealth}
        contentProtected={overlayProt.contentProtection}
        passThrough={overlayProt.passThrough}
        onTogglePassThrough={() => void window.mc.setPassThrough(!overlayProt.passThrough)}
        showHud={showHud}
        dual={dual}
        phonesOnline={cOnline}
        answerStyle={{
          richness: settings?.llm.answerRichness ?? DEFAULT_RICHNESS,
          expertise: settings?.llm.answerExpertise ?? DEFAULT_EXPERTISE,
          personas: settings?.llm.personas ?? [],
          activePersonaId: settings?.llm.activePersonaId ?? '',
        }}
        onPickAnswerStyle={(p) => void pickAnswerStyle(p)}
        onManagePersonas={() =>
          setOpenPanel({ view: 'settings', tab: 'general', section: 'personas' })
        }
        panelAlpha={settings?.ui.panelAlpha ?? PANEL_ALPHA_DEFAULT}
        overlayAlpha={settings?.ui.overlayAlpha !== false}
        onLivePanelAlpha={livePanelAlpha}
        onCommitPanelAlpha={(v) => void commitPanelAlpha(v)}
        onStartStop={() => (capturing ? void stopCapture() : void startCapture())}
        onSelectThem={(id) => void selectThemInput(id)}
        onSelectMic={(id) => void selectMic(id)}
        onToggleContinuous={() => setContinuous((v) => !v)}
        onToggleModel={() => void toggleAnswerModel()}
        onToggleAnswerLang={() => void toggleAnswerLang()}
        onToggleMic={() => void toggleMicCapture()}
        onSwitchMode={(d) => void switchMode(d)}
        onToggleStealth={() => void toggleStealth()}
        onToggleHud={() => setShowHud((v) => !v)}
        onOpenExam={() => void window.mc.openExam()}
        onOpenKnowledge={() =>
          setOpenPanel((p) =>
            p?.view === 'settings' && p.tab === 'knowledge' ? null : { view: 'settings', tab: 'knowledge' },
          )
        }
        onOpenSettings={() =>
          setOpenPanel((p) =>
            p?.view === 'settings' && p.tab === 'model' ? null : { view: 'settings', tab: 'model' },
          )
        }
        onOpenDiagnostics={() => setOpenPanel({ view: 'diagnostics' })}
        onOpenHelp={() => setOpenPanel({ view: 'help' })}
        onRerunWizard={() => void window.mc.rerunOnboarding()}
        onHide={() => window.mc.hide()}
        onQuit={() => window.mc.quit()}
      />

      {/* grandfathered users (settings.json predates the wizard) get one
          dismissible pointer at the new wizard; wizard-created profiles never
          carry onboarding.migratedFromV1, so they never see it */}
      {showUpgradeNotice && (
        <div className="upgrade-banner">
          <span>{t.app.upgradeNotice}</span>
          <button className="btn btn-sm btn-primary" onClick={() => void window.mc.rerunOnboarding()}>
            {t.app.upgradeCheck}
          </button>
          <button className="btn btn-sm" onClick={() => void dismissUpgradeNotice()}>
            {t.app.upgradeSkip}
          </button>
        </div>
      )}

      {updaterView && (
        <UpdateBanner
          view={updaterView}
          confirming={installConfirm}
          onAskConfirm={() => setInstallConfirm(true)}
          onCancelConfirm={() => setInstallConfirm(false)}
          onDownload={() => void window.mc.updaterAct('download')}
          onInstall={() => void window.mc.updaterAct('install')}
          onCheck={() => void window.mc.updaterAct('check')}
          onCancel={() => void window.mc.updaterAct('cancel')}
        />
      )}

      {openPanel?.view === 'diagnostics' && (
        <DiagnosticsPanel onClose={() => setOpenPanel(null)} />
      )}

      {openPanel?.view === 'help' && (
        <HelpPanel
          onClose={() => setOpenPanel(null)}
          onOpenSettings={() => setOpenPanel({ view: 'settings', tab: 'model' })}
          onOpenDiagnostics={() => setOpenPanel({ view: 'diagnostics' })}
        />
      )}

      {openPanel?.view === 'settings' && settings && (
        <SettingsPanel
          settings={settings}
          initialTab={openPanel.tab}
          initialSection={openPanel.section}
          health={health ?? undefined}
          sessionId={currentId}
          updater={updaterView ?? undefined}
          onSettingsRefreshed={setSettings}
          onSaved={(s) => {
            setSettings(s);
            answerLangRef.current = s.llm.answerLang;
            setOpenPanel(null);
          }}
          onClose={() => setOpenPanel(null)}
          onRerunWizard={() => {
            setOpenPanel(null);
            void window.mc.rerunOnboarding();
          }}
          onOpenDiagnostics={() => setOpenPanel({ view: 'diagnostics' })}
          onOpenHelp={() => setOpenPanel({ view: 'help' })}
        />
      )}

      <div
        className="prompt-shell"
        style={
          {
            '--rail-split': String(settings?.ui.railSplit ?? RAIL_SPLIT_DEFAULT),
            // keep mounted (preserves composer/scroll state) but yield the space
            // to the full-height panel so it never squeezes answers into 60vh
            ...(openPanel ? { display: 'none' } : {}),
          } as CSSProperties
        }
      >
        <TranscriptRail
          segments={segments}
          partials={partials}
          answersReady={answersReady}
          answersHint={t.health.answersDisabled}
          onAsk={(text) => askLlm('segment', text)}
          onTranslate={translateSegment}
          onRevert={revertSegment}
          onClear={clearTranscript}
          railSplit={settings?.ui.railSplit ?? RAIL_SPLIT_DEFAULT}
          onCommitRailSplit={persistRailSplit}
        />
        <PromptFocus
          sessions={sessions}
          currentId={currentId}
          turns={current?.turns ?? []}
          resumeName={current?.resumeName}
          resumeChars={current?.resumeText?.length ?? 0}
          jdName={current?.jdName}
          jdChars={current?.jdText?.length ?? 0}
          notice={kbNotice}
          visionReady={visionReady}
          answersReady={answersReady}
          answersHint={t.health.answersDisabled}
          onSwitch={setCurrentId}
          onNew={createSession}
          onDelete={deleteSession}
          onRename={renameSession}
          onPickKb={(slot) => void pickKb(slot)}
          onClearKb={clearKb}
          historyOpen={settings?.ui.answerHistoryOpen ?? false}
          onToggleHistory={(open) => void persistHistoryOpen(open)}
          onCancel={cancelTurn}
          onClear={() => patchSession(currentIdRef.current, (s) => ({ ...s, turns: [] }))}
          onFreeAsk={(q) => askLlm('free', q)}
          onShotAsk={askShot}
        />
      </div>

      <StatusBar
        asr={asr}
        capturing={capturing}
        hud={showHud ? hud : undefined}
        health={health ?? undefined}
        cacheHitRate={cacheHitRate}
        ragState={ragState}
        onOpenHealth={() =>
          setOpenPanel((p) =>
            p?.view === 'settings' && p.tab === 'health' ? null : { view: 'settings', tab: 'health' },
          )
        }
        onOpenKnowledge={() =>
          setOpenPanel((p) =>
            p?.view === 'settings' && p.tab === 'knowledge' ? null : { view: 'settings', tab: 'knowledge' },
          )
        }
      />
    </div>
    </I18nProvider>
  );
}
