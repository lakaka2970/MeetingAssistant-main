/**
 * MeetingAssistant main process: overlay window, stealth, hotkeys,
 * settings, IPC hub, ASR worker host. PLAN.en.md §5.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  safeStorage,
  screen,
  session,
  shell,
} from 'electron';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { spawn } from 'child_process';
import { release } from 'os';
import { join } from 'path';
import {
  captureKindForPlatform,
  linuxOzonePlatform,
  overlayAlphaSupported,
  whisperExecutionProvidersForPlatform,
  type LinuxDisplayBackend,
} from '../shared/platform';
import { AsrHost } from './asrHost';
import { collectGlossary } from './asr/glossarySources';
import {
  LocalPythonProbe,
  buildDiagnosticsReport,
  recentDiagnosticErrors,
  recordDiagnosticError,
} from './diagnostics';
import { openExternalUrl } from './externalLinks';
import { FunasrSidecar, parseLocalWsPort, pythonCandidates, resolvePython } from './funasrSidecar';
import { resolveTestApiKey, runProviderTest, withoutCandidateKey } from './providerTest';
import { getResourceRoot } from './resourcePaths';
import { SettingsStore, plainCipher, type SecretCipher } from './settings';
import { SETUP_READY_MARKER, createSetupWindow } from './setupWindow';
import { AppTray, trayIconPath } from './tray';
import { computeOverlayProtection } from '../shared/stealthPassthrough';
import { isRendererCommand, type TrayCommand, type TrayMenuState } from '../shared/trayMenu';
import type { UpdaterAction, UpdaterView } from '../shared/protocol';
import { KnowledgeStore } from './knowledge';
import { KnowledgeFileStore } from './knowledgeFiles';
import { SessionStore, asSessionsFile } from './sessions';
import { RagService, MIN_QUERY_CHARS, type RetrieveResult } from './rag/service';
import { isQuestionBankRef, type TierPlan } from '../shared/ragTiers';
import { createLibraryImporter, emptyImportResult } from './rag/library';
import { buildAutoKb } from './rag/autoKb';
import { SpeculativeCache, specKey } from './rag/speculative';
import { SkillsManager } from './skills/manager';
import { extractMemoFacts, formatFactsHint } from './consistency/facts';
import { NativeAudioCapture } from './audio/nativeCapture';
import { applyLinuxAutostart, linuxAutostartEnabled } from './autostartLinux';
import { LinuxLoopbackCapture, listLinuxLoopbackSinks, pickLoopbackSink } from './audio/linuxLoopback';
import { decideRoute, isOcrConfigured, ocrDataUrl } from './vision/ocrPrefilter';
import { formatWebLines, webSearch, webSources, type WebSearchOutcome } from './websearch';
import { supplementMessages, isNoSupplement } from '../shared/webSupplement';
import { DEFAULT_SEARCH_PROVIDER } from '../shared/searchProviders';
import { ExamBanks } from './exam/banks';
import { CompanionBridge, type CompanionSettings } from './companion/bridge';
import type { ControlCommand } from './companion/control';
import { destroyConnectWindow, showConnectWindow } from './connectWindow';
import { createExamWindow, destroyExamWindow } from './examWindow';
import {
  buildExamAskMessages,
  buildExamCheckMessages,
  buildPersonaResearchMessages,
  buildTranscribeMessages,
  withScreenImage,
} from './llm/examPrompts';
import { parseSingleQuestion, type BankEntry } from '../shared/bankParse';
import { decideBankAnswer, formatBankBlock, type ExamSubMode } from '../shared/bankStore';
import { parseCheckOutput, shouldRunCheck } from '../shared/answerCheck';
import { buildPersonaBlock, defaultPersona, parsePersona } from '../shared/persona';
import { offThinkingOption } from '../shared/thinking';
import { GATE_TIMEOUT_MS, gateMessages, heuristic, parseVerdict, GateMemory } from '../shared/questionGate';
import { decideShotWeb, shouldRaiseLocalExamWindow } from '../shared/shotWeb';
import type { SpecAskStats } from '../shared/specAskStats';
import { looksTechnical } from '../shared/asrCorrect';
import type {
  CompanionState,
  ExamAskPayload,
  ExamBankCandidateView,
  ExamEvent,
  ExamOrigin,
  ExamStatusView,
  LlmGateResult,
} from '../shared/protocol';
import type { RagHitView } from '../shared/protocol';
import { DOC_EXTENSIONS, LIBRARY_EXTENSIONS, extractDocText, isLibraryExtension } from './docparse';
import { importGlobalKnowledge } from './globalKnowledgeImport';
import { basename } from 'path';
import { chatOnce, chatStream, hasImageContent, LlmStreamError, type ChatResult, type LlmConfig } from './llm/adapter';
import { DeltaCoalescer } from './llm/deltaCoalescer';
import { findPresetByEndpoint } from '../shared/providerCatalog';
import {
  FailureBook,
  planBackends,
  resolveEndpointForPreset,
  streamWithFallback,
  type Endpoint,
} from './llm/router';
import { visionChat } from './llm/vision';
import {
  buildAnswerMessages,
  buildMemoUpdateMessages,
  buildOcrAnswerMessages,
  buildPrewarmMessages,
  buildStablePrefix,
  buildCorrectMessages,
  buildTranslateMessages,
  buildVisionMessages,
  clampMemo,
  classifyQuestion,
  retrievalQuery,
  type PromptLayers,
} from './llm/prompts';
import { buildPersonaDraftMessages, finalizePersonaDraft } from './llm/personaPrompts';
import {
  buildStyleDirectives,
  DEFAULT_ANSWER_TEMPERATURE,
  DEFAULT_EXPERTISE,
  DEFAULT_RICHNESS,
  RICHNESS_MAX_TOKENS,
  type AnswerExpertise,
  type AnswerRichness,
} from '../shared/answerStyle';
import { resolveActivePersona } from '../shared/personas';
import type {
  AppInfo,
  KnowledgeFilesState,
  KnowledgeImportResult,
  LoopbackSinksView,
  PublicSettings,
  SystemLoopbackKind,
  UiLang,
} from '../shared/protocol';
import {
  IPC,
  type AsrEvent,
  type LlmAskPayload,
  type LlmEvent,
  type OnboardingCompletePayload,
  type OnboardingProgressPatch,
  type ProviderTestRequest,
  type ProviderTestResult,
  type SessionsFile,
  type SettingsPatch,
  type StoredSession,
  type StoredTurn,
} from '../shared/protocol';
import { mainStrings } from './uiStrings';
import { checkForUpdate } from './updateCheck';
import { shouldAutoCheck, type UpdateCheck } from '../shared/updateCheck';
import { detectCapability, updaterGate, type UpdaterState } from '../shared/updateInstall';
import { createUpdater, type Updater } from './updateInstall';

const MODEL_ID = 'onnx-community/whisper-large-v3-turbo-ONNX';

/** tray 「检查更新」 (Phase 4). A real updater is Phase 5; until then the honest
 * answer is the releases page, opened through the same allowlist as every other
 * documentation link. The tray's download entry uses this when a check could not
 * reach GitHub — the page is still the only way to download. */
const RELEASES_URL = 'https://github.com/lakaka2970/MeetingAssistant-main/releases/latest';

/** the last update check this session, shown in the tray menu */
let lastUpdateCheck: UpdateCheck | null = null;

/**
 * Transcripts and questions are the most sensitive bytes this app touches —
 * they never reach the default log. Set MC_VERBOSE_LOGS=1 when diagnosing a
 * pipeline issue on your own machine; never ship it in a support bundle.
 */
const VERBOSE_LOGS = process.env.MC_VERBOSE_LOGS === '1';

/** Region-selection overlay: shows the captured screen as an opaque bg (so a
 * content-protected window never renders black locally) and lets the user drag
 * a rectangle. Uses window.mc from the shared preload. */
const regionOverlayHtml = (tip: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;cursor:crosshair;user-select:none}
#img{position:fixed;inset:0;width:100vw;height:100vh;object-fit:fill}
#dim{position:fixed;inset:0;background:rgba(0,0,0,0.35)}
#sel{position:fixed;display:none;border:2px solid #2a6df4;box-shadow:0 0 0 9999px rgba(0,0,0,0.35)}
#tip{position:fixed;top:14px;left:50%;transform:translateX(-50%);color:#fff;background:rgba(0,0,0,0.65);padding:6px 14px;border-radius:8px;font:13px 'Microsoft YaHei',sans-serif;z-index:9}
</style></head><body>
<img id="img"/><div id="dim"></div><div id="sel"></div>
<div id="tip">${tip}</div>
<script>
(async()=>{try{const u=await window.mc.regionImage();if(u){document.getElementById('img').src=u;}}catch(e){}})();
let sx,sy,drag=false;const sel=document.getElementById('sel'),dim=document.getElementById('dim');
function rect(e){return{x:Math.min(sx,e.clientX),y:Math.min(sy,e.clientY),width:Math.abs(e.clientX-sx),height:Math.abs(e.clientY-sy)};}
function upd(e){const r=rect(e);sel.style.left=r.x+'px';sel.style.top=r.y+'px';sel.style.width=r.width+'px';sel.style.height=r.height+'px';}
addEventListener('mousedown',e=>{drag=true;sx=e.clientX;sy=e.clientY;dim.style.display='none';sel.style.display='block';upd(e);});
addEventListener('mousemove',e=>{if(drag)upd(e);});
addEventListener('mouseup',e=>{if(!drag)return;drag=false;const r=rect(e);if(r.width>4&&r.height>4)window.mc.regionRect(r);else window.mc.regionCancel();});
addEventListener('keydown',e=>{if(e.key==='Escape')window.mc.regionCancel();});
</script></body></html>`;

app.setName('MeetingAssistant');

// E2E/demo hook: run against an isolated profile — must precede the
// single-instance lock so a test instance never collides with a real one
if (process.env.MC_USERDATA) app.setPath('userData', process.env.MC_USERDATA);

/**
 * Linux: the Ozone backend decides whether global shortcuts work at all, and it
 * is chosen by Chromium before the JS main runs — measured on Electron 41:
 * neither `app.commandLine.appendSwitch('ozone-platform', …)` nor
 * `ELECTRON_OZONE_PLATFORM_HINT` set from here has any effect, the process stays
 * on Wayland. Only the real command line does, so honour the stored preference
 * by relaunching once with the flag.
 *
 * Dev builds are excluded: `electron-vite dev` owns the child process and would
 * treat the relaunch as a crash. Run `npx electron . --ozone-platform=x11` there.
 */
function relaunchForDisplayBackend(stored: LinuxDisplayBackend): boolean {
  const ozone = linuxOzonePlatform(stored);
  if (!ozone || !app.isPackaged) return false;
  if (process.env.XDG_SESSION_TYPE !== 'wayland') return false;
  if (process.argv.some((a) => a.startsWith('--ozone-platform'))) return false;
  if (process.env.MC_BACKEND_RELAUNCHED === ozone) return false;
  console.log(`[main] relaunching with --ozone-platform=${ozone}`);
  const child = spawn(process.execPath, [...process.argv.slice(1), `--ozone-platform=${ozone}`], {
    env: { ...process.env, MC_BACKEND_RELAUNCHED: ozone },
    stdio: 'inherit',
  });
  child.unref();
  return true;
}

if (process.platform === 'linux') {
  const stored = readStoredLinuxDisplayBackend();
  const active = process.argv.find((a) => a.startsWith('--ozone-platform'));
  const wanted = linuxOzonePlatform(stored);
  console.log(
    `[main] linux display backend: ${stored} (${active ?? wanted ?? 'electron default'})`,
    wanted && !active && !app.isPackaged
      ? '— dev build, run `npx electron . --ozone-platform=x11` for global hotkeys'
      : '',
  );
  if (relaunchForDisplayBackend(stored)) {
    // the relaunched instance owns the session — quit before the single-instance
    // lock, or this process would be the one the user finds in the tray
    app.exit(0);
  }
}

/**
 * Read straight off disk because the settings store is not constructed yet at
 * this point (it wants userData plus safeStorage) — same settings.json the store
 * loads moments later.
 *
 * 'x11' when the key is missing: a file from before this setting means the user
 * ran on native Wayland with no working global shortcut. First run has no file
 * at all and gets the same answer.
 */
function readStoredLinuxDisplayBackend(): LinuxDisplayBackend {
  try {
    const text = readFileSync(join(app.getPath('userData'), 'settings.json'), 'utf8');
    const raw = JSON.parse(text) as { ui?: { displayBackend?: LinuxDisplayBackend } };
    const stored = raw?.ui?.displayBackend;
    return stored === 'auto' || stored === 'wayland' || stored === 'x11' ? stored : 'x11';
  } catch {
    return 'x11';
  }
}

if (!app.requestSingleInstanceLock()) {
  // Never exit silently here. The instance this collides with is stealth by
  // default and has no taskbar entry, so from the user's side there is nothing
  // on screen to notice, let alone close — a quiet exit is indistinguishable
  // from "the app is broken and will not start". Say what is running and how to
  // get out of it.
  app
    .whenReady()
    .then(() => {
      const zh = app.getLocale().toLowerCase().startsWith('zh');
      // the tool the user actually has to reach for differs per desktop
      const procTool =
        process.platform === 'win32'
          ? zh
            ? '任务管理器'
            : 'Task Manager'
          : process.platform === 'darwin'
            ? zh
              ? '活动监视器'
              : 'Activity Monitor'
            : zh
              ? '系统监视器（或 pkill meeting-assistant）'
              : 'the system monitor (or pkill meeting-assistant)';
      dialog.showMessageBoxSync({
        type: 'info',
        title: 'MeetingAssistant',
        message: zh ? 'MeetingAssistant 已经在运行了。' : 'MeetingAssistant is already running.',
        detail: zh
          ? '窗口默认隐身、且不出现在任务栏，所以你可能完全看不到它。\n\n' +
            '请到系统托盘找 MeetingAssistant 图标 → 右键 → 退出，再重新打开。\n' +
            `托盘里也没有的话，在${procTool}中结束 MeetingAssistant 进程。`
          : 'The window is stealth by default and has no taskbar entry, so it may be entirely invisible.\n\n' +
            'Find the MeetingAssistant icon in the system tray → right-click → Quit, then open it again.\n' +
            `If the tray has no icon either, end the MeetingAssistant process in ${procTool}.`,
        buttons: [zh ? '知道了' : 'OK'],
      });
    })
    .finally(() => app.exit(0));
} else {
  bootstrap();
}

function bootstrap(): void {
  let win: BrowserWindow | null = null;
  /** first-run wizard window; mutually exclusive with `win` until completion */
  let setupWin: BrowserWindow | null = null;
  /** the wizard was reopened from a running main window (设置 → 重新运行配置
   * 向导 / the upgrade notice). Re-run mode never quits the app. */
  let setupRerun = false;
  let settings: SettingsStore;
  let knowledge: KnowledgeStore;
  let knowledgeFiles: KnowledgeFileStore;
  let sessionStore: SessionStore;
  let rag: RagService;
  let skills: SkillsManager;
  /** 做题模式: its own window, its own banks, its own answer pipeline */
  let examWin: BrowserWindow | null = null;
  /** 双屏: the QR / pairing window, shown when the bridge is turned on */
  let connectWin: BrowserWindow | null = null;
  const examBanks = new ExamBanks();
  /** one classifier call per transcript line, never twice for the same text */
  const gateMemory = new GateMemory();
  let osLang: UiLang = 'zh';
  /** set by before-quit so window handlers stop prompting mid-shutdown */
  let quitting = false;
  /** an ASR-affecting settings patch arrived while the wizard owned the flow */
  let pendingAsrRestart = false;
  /** P2: glossary terms for the async-correction budget gate (set by buildGlossary) */
  let correctionGlossaryTerms: string[] = [];
  /** P2: last few segment texts, given to the async corrector as context */
  const recentSegmentLines: string[] = [];
  /**
   * Whole-screen capture → read the question → 题库 → AI → 网络. Bound to
   * 截屏问答热键 (ui.hotkeyShot) and to the connect window's button.
   *
   * Named through this binding because registerHotkeys() runs before
   * `startMainApp` builds the pipeline it closes over.
   *
   * When the dual-screen companion is off, the exam window is raised first: an
   * answer that goes only to a hidden overlay is an answer nobody sees. When
   * it is on, the paired device is the display and this machine stays silent
   * (shouldRaiseLocalExamWindow).
   */
  let screenShotAsk: (() => Promise<{ ok: boolean; ms: number; seq: number }>) | null = null;
  /** renderer capture lifecycle; the tray menu and the diagnostics report read it */
  let capturing = false;
  /**
   * v1.0.1 ⑦: the two things main cannot observe otherwise, cached so the
   * companion `st` state costs no IPC round-trip when a phone asks. Declared
   * here — before the handlers that write them — because every one of those
   * listeners is registered in this same scope.
   */
  let ctlContinuous = false;
  let ctlSessions: SessionsFile | null = null;
  const asr = new AsrHost();
  const sidecar = new FunasrSidecar();
  const tray = new AppTray();
  /** v1.0.4 install state; null on every machine that cannot self-update */
  let updater: Updater | null = null;
  /**
   * LAN companion: phones on the same network show the transcript and the
   * answers. Taps the event streams at their source in this process, so the
   * display works with no window open at all — which is also what makes the
   * whole thing invisible to a screen share.
   *
   * `settings` is only assigned later, inside whenReady; the closure defers the
   * read to the first call, which is after that.
   */
  const companion = new CompanionBridge(
    (): CompanionSettings => {
      const c = settings.getPublic().companion;
      return {
        enabled: c.enabled,
        port: c.port,
        pushExam: c.pushExam,
        pushInterview: c.pushInterview,
        pushTranscript: c.pushTranscript,
        pushScreenshot: c.pushScreenshot,
        useHttps: c.useHttps,
        jpegQuality: c.jpegQuality,
        maxDim: c.maxDim,
        allowControl: c.allowControl,
        allowItems: c.allowItems,
      };
    },
    app.getPath('userData'),
    () => {},
    // a phone just got onto the bridge: put the QR away. Leaving it up is
    // leaving a live credential up, and it is no longer needed by anyone.
    () => {
      if (connectWin && !connectWin.isDestroyed() && connectWin.isVisible()) {
        console.log('[connect] 手机已连上，收起连接窗口');
        connectWin.hide();
      }
      // and hand the display over: the overlay hides, the phone becomes the screen
      if (win && !win.isDestroyed()) win.webContents.send(IPC.companionConnected);
    },
  );
  /** one place where an ASR event reaches the overlay AND the phones */
  const publishAsr = (ev: AsrEvent): void => {
    if (win && !win.isDestroyed()) win.webContents.send(IPC.asrEvent, ev);
    companion.publishAsr(ev);
  };
  const desktopDeltaCoalescer = new DeltaCoalescer((ev) => {
    if (win && !win.isDestroyed()) win.webContents.send(IPC.llmEvent, ev);
  });
  const publishLlm = (ev: LlmEvent): void => {
    // Desktop coalesces per-token deltas into 40ms / 24-char frames; the phone
    // bridge already runs its own delta merge and receives events directly.
    desktopDeltaCoalescer.push(ev);
    companion.publishLlm(ev);
  };
  /** the window that asked for main-process capture — it gets the level meter
   * and any failure. Not always `win`: the setup wizard runs in its own window
   * and has to meter the same audio path it will ship the user into. */
  let captureWatcher: Electron.WebContents | null = null;
  /** what the tap actually delivered, read by the MC_E2E_LOOPBACK self-check */
  let e2ePcmFrames = 0;
  let e2ePcmSamples = 0;
  let e2eFirstPcmAt = 0;
  let e2eStartAt = 0;
  const onCapturedPcm = (pcm: Float32Array, captureTs: number): void => {
    // copy: the worker owns this Buffer's lifecycle; sendPcm expects an
    // offset-free ArrayBuffer (1600 f32 samples = 6.4 KB — negligible)
    asr.sendPcm(pcm.slice().buffer as ArrayBuffer, captureTs, 'them');
    if (e2ePcmFrames === 0) e2eFirstPcmAt = Date.now();
    e2ePcmFrames++;
    e2ePcmSamples += pcm.length;
    if (!captureWatcher || captureWatcher.isDestroyed()) return;
    // RMS, not peak: the wizard meters the renderer capture with rmsOf(), and
    // a peak would read normal room noise as someone speaking
    let square = 0;
    for (let i = 0; i < pcm.length; i++) square += pcm[i] * pcm[i];
    captureWatcher.send(IPC.nativeCaptureLevel, Math.sqrt(square / Math.max(1, pcm.length)));
  };
  const onCaptureError = (message: string): void => {
    console.warn('[system-loopback]', message);
    const target = captureWatcher && !captureWatcher.isDestroyed() ? captureWatcher : win?.webContents;
    target?.send(IPC.nativeCaptureError, message);
  };

  /** upgrade P1.5: optional napi-rs loopback — absent artifact = graceful
   * fallback to the renderer Web Audio path (settings.audio.captureBackend) */
  const nativeAudio = new NativeAudioCapture({
    resourceRoot: getResourceRoot(),
    onPcm: onCapturedPcm,
    onError: onCaptureError,
  });

  /** Linux counterpart: a PipeWire monitor tap. Chromium will not hand a sink
   * monitor to getUserMedia (measured: enumerateDevices lists only the physical
   * mic) and Electron's `audio: 'loopback'` token is Windows-only, so a child
   * pw-record is the only way the meeting audio can be reached here. */
  const pipewireAudio =
    process.platform === 'linux'
      ? new LinuxLoopbackCapture({ onPcm: onCapturedPcm, onError: onCaptureError })
      : null;

  const systemLoopbackKind: SystemLoopbackKind =
    process.platform === 'win32' && nativeAudio.available()
      ? 'wasapi'
      : process.platform === 'linux' && pipewireAudio?.available()
        ? 'pipewire'
        : 'none';

  const systemLoopback = {
    kind: systemLoopbackKind,
    get available(): boolean {
      return this.kind !== 'none';
    },
    start(deviceId?: string): Promise<void> {
      if (process.platform === 'linux') {
        if (!pipewireAudio) return Promise.reject(new Error('linux loopback unavailable'));
        return pipewireAudio.start(deviceId ?? '');
      }
      return nativeAudio.start('loopback', deviceId);
    },
    stop(): void {
      pipewireAudio?.stop();
      nativeAudio.stop();
      captureWatcher = null;
    },
  };
  if (systemLoopbackKind !== 'none') {
    console.log(`[system-loopback] available: ${systemLoopbackKind}`);
  }

  /**
   * env-gated self-check, same convention as the other MC_E2E_* hooks: start the
   * main-process tap and exit 0 only if samples really reach the ASR host. This
   * is the one Linux feature that cannot be judged from a window's appearance.
   */
  if (process.env.MC_E2E_LOOPBACK === '1') {
    // window is tunable: measuring a real utterance through the whole
    // tap → VAD → engine → segment chain needs longer than a smoke test does
    const windowMs = Math.max(1000, Number(process.env.MC_E2E_LOOPBACK_MS ?? 5000));
    setTimeout(() => {
      e2eStartAt = Date.now();
      systemLoopback
        .start(process.env.MC_E2E_LOOPBACK_SINK || undefined)
        .then(() => new Promise((r) => setTimeout(r, windowMs)))
        .then(() => {
          const firstFrameMs = e2eFirstPcmAt && e2eStartAt ? e2eFirstPcmAt - e2eStartAt : -1;
          console.log(
            `[e2e-loopback] frames=${e2ePcmFrames} samples=${e2ePcmSamples} startToFirstPcmMs=${firstFrameMs}`,
          );
          systemLoopback.stop();
          app.exit(e2ePcmSamples > 0 ? 0 : 1);
        })
        .catch((e: Error) => {
          console.log(`[e2e-loopback] FAILED: ${e.message}`);
          app.exit(1);
        });
    }, 1200);
  }

  /** main-process strings in the current UI language */
  const T = () => mainStrings(settings.data.ui.lang, osLang);

  /** getPublic() + real knowledge char count (KB lives outside settings.json) */
  function publicSettings(): PublicSettings {
    const pub = settings.getPublic();
    pub.knowledge = { chars: knowledge.chars };
    pub.systemLoopback = { kind: systemLoopbackKind, available: systemLoopback.available };
    return pub;
  }

  /**
   * P1-1: build the term list once per ASR (re)start — never per sentence.
   * Sources, best first: the bound knowledge base's aliases/scenarios, then the
   * vector store (the only automatic source when no KB is bound), then the
   * user's own entries. Costs one pass over ≤400 record heads, in main.
   */
  function buildGlossary(): { terms: string[]; contextText: string; hotwords: string[] } {
    const g = settings.data.asr.glossary;
    if (g?.enabled === false) return { terms: [], contextText: '', hotwords: [] };
    let kb: { aliases: Record<string, string[]>; scenarios: string[] } | null = null;
    try {
      const bound = (settings.data.rag?.kbIndex ?? '').trim();
      if (bound) {
        const hits = rag.kbSample();
        if (hits) kb = hits;
      }
    } catch {
      kb = null; // a broken KB must not stop ASR from starting
    }
    const out = collectGlossary({
      kb,
      vectorTexts: rag.recordsForGlossary(400),
      manual: g?.manual ?? [],
    });
    correctionGlossaryTerms = out.terms;
    console.log(
      `[asr] glossary: ${out.terms.length} terms (context ${out.contextText.length} chars, hotwords ${out.hotwords.length})`,
    );
    return out;
  }

  function buildAsrOptions() {
    const a = settings.data.asr;
    const backend = a.backend ?? 'local';
    // each backend has its own config slot so switching never clobbers the others
    let cloud: { baseUrl: string; model: string; apiKey: string } | undefined;
    if (backend === 'local-realtime') {
      // fixed localhost sidecar (auto-spawned); only the model is a choice
      cloud = {
        baseUrl: 'ws://127.0.0.1:10097',
        model: a.localRealtime?.model ?? 'fun-asr-nano',
        apiKey: '',
      };
    } else if (backend === 'cloud-realtime') {
      const rtKey = settings.getRealtimeAsrApiKey() ?? '';
      if (a.realtime?.baseUrl && a.realtime?.model && rtKey) {
        cloud = { baseUrl: a.realtime.baseUrl, model: a.realtime.model, apiKey: rtKey };
      }
    } else if (a.cloud?.baseUrl && a.cloud?.model && settings.getCloudAsrApiKey()) {
      cloud = { baseUrl: a.cloud.baseUrl, model: a.cloud.model, apiKey: settings.getCloudAsrApiKey()! };
    }
    return {
      // the worker treats both realtime flavors identically (same WS engine)
      backend: (backend === 'local-realtime' ? 'cloud-realtime' : backend) as
        | 'local'
        | 'cloud'
        | 'cloud-realtime',
      modelsDir: a.modelsDir ?? join(app.getPath('userData'), 'models'),
      modelId: MODEL_ID,
      ep: whisperExecutionProvidersForPlatform(process.platform),
      language: a.language,
      cloud,
      // upgrade P1: English fast lane (moonshine-tiny) + strategy mode
      strategy:
        backend === 'local' && a.moonshineEnabled
          ? {
              mode: a.strategy ?? 'balanced',
              moonshine: true,
              remoteHost: settings.data.rag?.remoteHost ?? 'https://hf-mirror.com',
            }
          : undefined,
      // P1-1: only the realtime engines take terms and whisper/HTTP segment ASR
      // have no field for them — but P1-2's local correction runs on every
      // backend and needs the terms list, so it is built regardless (the
      // streaming-only fields stay ignored by the non-streaming engines)
      glossary: buildGlossary(),
      // P0-2: only the streaming backend reads this; the others ignore it
      streamMode: a.streamMode === 'persistent' ? ('persistent' as const) : ('per-utterance' as const),
      // P1-2: worker-side pinyin correction; off unless the user opted in
      localCorrection:
        a.localCorrection === 'on' ? ('on' as const) : a.localCorrection === 'dry-run' ? ('dry-run' as const) : ('off' as const),
    };
  }

  /** start the ASR worker; a local ws:// realtime backend auto-spawns the
   * python sidecar first (selecting the preset is all the user does) */
  async function startAsr(): Promise<void> {
    const opts = buildAsrOptions();
    const port = opts.backend === 'cloud-realtime' ? parseLocalWsPort(opts.cloud?.baseUrl) : null;
    if (port) {
      try {
        // NOT app.getAppPath(): packaged that resolves inside app.asar, which
        // python cannot read and the OS cannot use as a spawn cwd
        await sidecar.ensureRunning(port, getResourceRoot(), opts.cloud?.model);
        console.log(`[sidecar] local ASR ready on :${port}`);
      } catch (e) {
        const message = T().sidecarFail((e as Error).message);
        console.error(`[sidecar] ${message}`);
        recordDiagnosticError('sidecar', (e as Error).message);
        publishAsr({ kind: 'error', message, fatal: true });
        return;
      }
    } else {
      await sidecar.stop(); // switched away from local — reclaim its RAM/VRAM
    }
    asr.start(opts);
  }

  const safeCipher: SecretCipher = {
    available: () => safeStorage.isEncryptionAvailable(),
    secure: true,
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  };

  function cipher(): SecretCipher {
    if (safeCipher.available()) return safeCipher;
    console.warn('[security] OS secret storage unavailable; API keys will only be obfuscated');
    return plainCipher;
  }

  // ---- window visibility + system tray ----------------------------------
  // Quit/hide matrix (Phase 4):
  //   hide  (hotkey / 「—」 / tray toggle) -> window stays alive, app keeps
  //         running, tray is the way back; NEVER quits.
  //   quit  (titlebar ✕ / tray 退出 / OS shutdown) -> app.quit() -> before-quit
  //         reaps the ASR utilityProcess, the python sidecar and the tray.
  //   first-run wizard closed without completing -> app.quit() (Phase 2), since
  //         nothing is configured and no main window exists yet.
  //   re-run wizard closed -> main window keeps running; window-all-closed does
  //         not fire because the overlay is still open (possibly hidden).

  function showWindow(): void {
    if (!win) return;
    // Explicitly summoned window is meant to be operated with mouse/keyboard;
    // it returns to pass-through on the first blur/hide.
    interactOverride = true;
    applyStealth();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function toggleWindow(): void {
    if (!win) return;
    if (win.isVisible()) win.hide();
    else showWindow();
  }

  function trayState(): TrayMenuState {
    // the install entries appear only where they can do something
    const view = updaterView();
    return {
      windowVisible: !!win?.isVisible(),
      capturing,
      passThrough: passThroughFeatureActive() ? overlayProtection().passThrough : null,
      update: lastUpdateCheck,
      updater: view.allowed ? view.state : null,
    };
  }

  /**
   * Ask GitHub for the latest release and let the tray show what came back.
   * This request downloads nothing and runs nothing; the click that follows
   * opens a page in the browser like every other link here. With installing
   * turned ON it also asks the installer's own manifest, so the tray and the
   * overlay can offer a real download — that second request is what the 设置
   * hint discloses, and it is the only extra traffic this function can cause.
   */
  async function runUpdateCheck(): Promise<void> {
    const result = await checkForUpdate(app.getVersion(), settings.data.update?.apiBase ?? '');
    lastUpdateCheck = result;
    // the stamp is what makes the daily cap survive a restart; it is main's own
    // bookkeeping, so no patch path exposes it to the renderer
    settings.data.update = { ...settings.data.update, lastCheckedAt: result.at };
    settings.save();
    if (result.state === 'available') console.log(`[update] v${result.version} 可下载`);
    else if (result.state === 'latest') console.log(`[update] 已是最新（v${result.version}）`);
    else console.warn(`[update] 检查失败：${result.reason}`);
    refreshTray();
    // v1.0.4: the releases API answers "is there something newer" and works
    // through a mirror; installing needs the installer's own manifest, so the
    // second request goes out ONLY when a newer release exists and the user
    // turned installing on. No update, no extra call.
    if (result.state === 'available' && updater && updaterView().allowed) void updater.check();
  }

  /** the opt-in path: only ever fires once a day, and only when asked for */
  function maybeAutoCheckForUpdate(): void {
    const u = settings.data.update;
    if (!shouldAutoCheck({ enabled: u?.autoCheck ?? false, now: Date.now(), lastAt: u?.lastCheckedAt })) {
      return;
    }
    void runUpdateCheck();
  }

  /**
   * Dev-only visual QA state (MC_UPDATER_DEMO=available|downloading|ready|
   * installing|failed). Whether a machine can install is a fact about the
   * installed app, so a dev run can never show the strip for real — and a strip
   * that has never been rendered is a strip nobody has checked. Ignored in a
   * packaged build, so no user is ever shown a state that is not real.
   */
  function demoUpdaterView(): UpdaterView | null {
    if (app.isPackaged) return null;
    const kind = (process.env.MC_UPDATER_DEMO ?? '').trim();
    if (!kind) return null;
    const version = '9.9.9';
    const states: Record<string, UpdaterState> = {
      available: { kind: 'available', version },
      downloading: { kind: 'downloading', version, percent: 42 },
      ready: { kind: 'ready', version },
      installing: { kind: 'installing', version },
      failed: { kind: 'failed', version, reason: '示例失败原因' },
    };
    const s = states[kind];
    if (!s) return null;
    return { capability: 'nsis', allowed: true, state: s };
  }

  /** the last update check this session, as the tray and the overlay show it */
  function updaterView(): UpdaterView {
    const demo = demoUpdaterView();
    if (demo) return demo;
    // capability is recomputed per call: it is cheap, and a dev build that
    // pretends to be packaged must not be trusted with an installer
    const capability = detectCapability({
      platform: process.platform,
      packaged: app.isPackaged,
      env: process.env,
    });
    const gate = updaterGate({
      enabled: settings.data.update?.autoUpdate === true,
      capability,
    });
    return {
      capability,
      allowed: gate.allowed,
      reason: gate.reason,
      state: gate.allowed ? (updater?.state ?? { kind: 'idle' }) : { kind: 'idle' },
    };
  }

  /** every state change lands in both places that show it: tray menu and overlay */
  function publishUpdaterState(): void {
    const view = updaterView();
    refreshTray();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.updaterState, view);
  }

  /**
   * Build the updater once the profile is loaded. Nothing here reaches the
   * network: electron-updater is only asked to check when the user turns the
   * setting on, and it is not even required on a machine that cannot install.
   */
  function initUpdater(): void {
    updater = createUpdater({ onReason: (why) => console.log(`[updater] not available here: ${why}`) });
    if (!updater) return;
    updater.onChange(publishUpdaterState);
    if (process.env.MC_UPDATER_CHECK) {
      // dev/QA hook, in the same spirit as MC_PANES_SHOT: the ordinary path
      // cannot reach electron-updater during testing, because the newest release
      // on GitHub is OLDER than the build under test, so 检查更新 answers
      // 已是最新 and never asks the installer's manifest. This forces that one
      // call so a packaged run can show the real feed working or failing, and
      // it is env-gated precisely because it reaches the network unasked.
      console.log('[updater] MC_UPDATER_CHECK: asking the install manifest');
      void updater.check();
    }
  }

  /** rebuild the tray menu — call after anything the menu shows has changed */
  function refreshTray(): void {
    tray.refresh();
  }

  /**
   * Effective content protection. The 隐身 toggle is the user's preference;
   * while a meeting is being captured the window is ADDITIONALLY forced
   * content-protected so it can never leak into a shared screen (auto-hide).
   * setContentProtection(true) → WDA_EXCLUDEFROMCAPTURE (Windows) /
   * NSWindowSharingNone (macOS): the window stays interactive locally but is
   * invisible to screen capture. Restored to the preference on capture stop.
   */
  // Runtime-only override: user explicitly switched the overlay into mouse-interactive
  // mode. Resets on blur / hide / capture start / stealth toggle so pass-through
  // re-engages automatically once the user clicks back into the shared app.
  let interactOverride = false;

  function overlayProtection() {
    return computeOverlayProtection({
      stealthSetting: settings.data.ui.stealth,
      capturing,
      passThroughSetting: settings.data.ui.passThroughInStealth !== false,
      interactMode: interactOverride,
    });
  }

  function passThroughFeatureActive(): boolean {
    return overlayProtection().contentProtection && settings.data.ui.passThroughInStealth !== false;
  }

  function applyPassThrough(): void {
    if (!win || win.isDestroyed()) return;
    const st = overlayProtection();
    try {
      // forward:false is essential — forwarding WM_MOUSEMOVE lets Chromium hover
      // logic run even while ignoring clicks.
      win.setIgnoreMouseEvents(st.passThrough, st.passThrough ? { forward: false } : {});
    } catch (e) {
      console.warn('[stealth] setIgnoreMouseEvents failed:', (e as Error).message);
    }
    if (!win.webContents.isDestroyed()) win.webContents.send(IPC.stealthState, st);
  }

  function setInteractOverride(on: boolean, focusWindow: boolean): void {
    interactOverride = on;
    applyStealth();
    if (!win || win.isDestroyed()) return;
    if (on && focusWindow) {
      if (!win.isVisible()) win.show();
      win.focus();
    } else if (!on) {
      win.blur();
    }
    refreshTray();
  }

  function toggleMouseMode(): void {
    if (!passThroughFeatureActive()) return;
    setInteractOverride(!interactOverride, true);
  }

  function applyStealth(): void {
    if (!win || win.isDestroyed()) return;
    const st = overlayProtection();
    win.setContentProtection(st.contentProtection);
    applyPassThrough();
  }

  // Safety net for focus edge cases (non-activating clicks, OS switching focus
  // without blur on our HWND, script-driven toggles): an unfocused overlay must
  // never stay mouse-interactive invisibly for long.
  const passThroughSafetyTimer = setInterval(() => {
    if (!interactOverride || !win || win.isDestroyed()) return;
    if (!win.isVisible() || !win.isFocused()) {
      interactOverride = false;
      applyPassThrough();
      refreshTray();
    }
  }, 1200);
  passThroughSafetyTimer.unref();
  app.on('before-quit', () => clearInterval(passThroughSafetyTimer));

  function handleTrayCommand(command: TrayCommand): void {
    if (command === 'toggle-pass-through') {
      toggleMouseMode();
      return;
    }
    if (command === 'quit') {
      app.quit();
      return;
    }
    if (command === 'toggle-window') {
      toggleWindow();
      return;
    }
    if (command === 'check-updates') {
      void runUpdateCheck();
      return;
    }
    if (command === 'update-download') {
      // the menu only carries this entry while the gate allows it, but a menu
      // is a snapshot — the click is re-checked, not trusted
      if (updater && updaterView().allowed) void updater.download();
      return;
    }
    if (command === 'open-release-page') {
      // the exact release when we know it, the releases page otherwise
      const url =
        lastUpdateCheck?.state === 'available' ? lastUpdateCheck.url : RELEASES_URL;
      void openExternalUrl(url);
      return;
    }
    if (isRendererCommand(command)) {
      // capture, sessions and the panels live in the renderer; a hidden window
      // would swallow the result, so make it visible first
      showWindow();
      win?.webContents.send(IPC.trayCommand, { command });
    }
  }

  function ensureTray(): void {
    if (tray.exists) return;
    tray.create({
      iconPath: trayIconPath(getResourceRoot()),
      labels: () => T().tray,
      state: trayState,
      onCommand: handleTrayCommand,
      onClick: toggleWindow,
      onDoubleClick: showWindow,
    });
  }

  /** one-shot notice the first time the window disappears (spec §A) */
  function noticeWindowHidden(): void {
    if (settings.data.ui.trayNoticeShown) return;
    // On Linux this arrives as a desktop notification, so a shell with no tray
    // is precisely when the user needs it; the Windows balloon needs a tray.
    if (!tray.exists && process.platform !== 'linux') return;
    settings.applyPatch({ ui: { trayNoticeShown: true } });
    const t = T();
    tray.notifyHidden(t.trayNoticeTitle, tray.exists ? t.trayNoticeBody : t.trayNoticeBodyNoTray);
    console.log('[tray] hide notice shown once');
  }

  /**
   * 开机自动启动. Deliberately inert in development: `setLoginItemSettings`
   * would register the electron.exe dev launcher (and on Linux Electron does
   * not implement it at all), so the stored intent is kept and applied by the
   * installed build instead.
   */
  function applyAutoLaunch(enabled: boolean): void {
    if (process.platform === 'linux') {
      // Electron has no setLoginItemSettings here; the XDG autostart entry is
      // what the desktop reads. Same packaged guard as everywhere: a dev build
      // must never register node_modules/electron/dist/electron at login.
      if (!app.isPackaged) {
        console.log(`[autolaunch] ${enabled ? 'on' : 'off'} stored; not applied in a dev build`);
        return;
      }
      try {
        const path = applyLinuxAutostart(enabled);
        console.log(`[autolaunch] linux ${enabled ? 'wrote' : 'removed'} ${path}`);
      } catch (e) {
        console.warn('[autolaunch] could not be applied:', (e as Error).message);
      }
      return;
    }
    if (!app.isPackaged) {
      console.log(`[autolaunch] ${enabled ? 'on' : 'off'} stored; not applied in a dev build`);
      return;
    }
    try {
      app.setLoginItemSettings({ openAtLogin: enabled });
    } catch (e) {
      console.warn('[autolaunch] could not be applied:', (e as Error).message);
    }
  }

  /** the OS is the source of truth; reconcile it with the stored intent once */
  function syncAutoLaunch(): void {
    if (!app.isPackaged) return;
    const wanted = !!settings.data.ui.autoLaunch;
    if (process.platform === 'linux') {
      // the entry file IS the OS state here
      try {
        if (linuxAutostartEnabled() !== wanted) applyLinuxAutostart(wanted);
      } catch (e) {
        console.warn('[autolaunch] could not be reconciled:', (e as Error).message);
      }
      return;
    }
    try {
      if (app.getLoginItemSettings().openAtLogin !== wanted) applyAutoLaunch(wanted);
    } catch (e) {
      console.warn('[autolaunch] could not be read:', (e as Error).message);
    }
  }

  /**
   * Raise (or create) the exam window. Top level in bootstrap because both the
   * global hotkeys and the tray reach it, not just the IPC handlers. Banks are
   * scanned on first open — never on boot, so an unbound or huge folder cannot
   * delay the interview window.
   */
  function openExamWindow(): BrowserWindow {
    if (examWin && !examWin.isDestroyed()) {
      examWin.show();
      examWin.focus();
      return examWin;
    }
    examWin = createExamWindow(settings).win;
    examWin.on('closed', () => {
      examWin = null;
    });
    const binds = (settings.data.exam?.banks ?? {}) as Partial<Record<ExamSubMode, string>>;
    if (Object.keys(binds).length) {
      void examBanks.bindAll(binds, (p) => {
        if (examWin && !examWin.isDestroyed()) examWin.webContents.send(IPC.examProgress, p);
      });
    }
    return examWin;
  }

  function registerHotkeys(): void {
    globalShortcut.unregisterAll();
    const failed: string[] = [];
    // one poisoned or occupied accelerator must not silence every other key —
    // register each in isolation and surface the aggregate to the user
    const reg = (key: string | undefined, handler: () => void): void => {
      if (!key) return;
      try {
        if (!globalShortcut.register(key, handler)) failed.push(key);
      } catch {
        failed.push(key);
      }
    };
    reg(settings.data.ui.hotkeyToggle, () => toggleWindow());
    // 截屏问答热键 = 整屏抓取 → 题库 → AI → 网络. It used to hand off to the
    // renderer's drag-a-region flow, which needs you to look at this screen
    // and answers through the vision model only — useless when the display is
    // a phone and wasteful even when it is not, since the local bank is both
    // faster and the source of truth. The 📷 button still does the region
    // flow for anyone who wants to crop first.
    // Before startMainApp exists there is no pipeline to call, so the old
    // renderer-routed flow remains the fallback rather than a dead key.
    reg(settings.data.ui.hotkeyShot, () => {
      if (screenShotAsk) void screenShotAsk();
      else if (win && !win.isDestroyed()) win.webContents.send(IPC.shotHotkey);
    });
    // Dual-screen has no reachable ⚡答 button (the window is hidden), so the
    // one thing you still need — "answer what they just said" — gets a key.
    reg(settings.data.ui.hotkeyAnswer, () => {
      if (win && !win.isDestroyed()) win.webContents.send(IPC.answerHotkey);
    });
    reg(settings.data.ui.hotkeyInteract, () => toggleMouseMode());
    // 做题模式: one hotkey raises the small window, one captures + answers.
    // The ask hotkey opens the window first so a cold press still works.
    reg(settings.data.exam?.hotkeyOpen, () => openExamWindow());
    reg(settings.data.exam?.hotkeyAsk, () => {
      // Phone-only mode: nothing appears on this screen, so a press works
      // even when the PC is face-down and the display is the phone.
      const c = settings.data.companion;
      if (c?.enabled && c.hotkeyToPhone && screenShotAsk) {
        void screenShotAsk();
        return;
      }
      const w = openExamWindow();
      // A cold-just-created window has no renderer to receive the event yet;
      // sending immediately silently drops the press.
      const sendShot = (): void => {
        if (!w.isDestroyed()) w.webContents.send(IPC.examShot);
      };
      if (w.webContents.isLoading()) w.webContents.once('did-finish-load', sendShot);
      else sendShot();
    });
    if (failed.length) {
      console.warn(`[main] hotkey registration failed (in use or invalid): ${failed.join(', ')}`);
      const t = T();
      const body =
        t.hotkeyFailBody(failed.join(', ')) +
        (process.platform === 'linux' ? ` ${t.hotkeyFailLinux}` : '');
      tray.notifyHidden(t.hotkeyFailTitle, body);
    } else {
      // positive marker: the absence of the warning above is easy to mistake
      // for "registration never ran", and hotkeys are the only way back to a
      // hidden window on every platform
      console.log('[main] hotkeys registered');
    }
  }

  // Short utility LLM calls (gate, correction, memo, translation) must NOT
  // inherit the model's default HIGH thinking: DeepSeek counts reasoning inside
  // max_tokens (a 6-token gate cap would return an empty verdict string).
  const toolNoThinking = () =>
    offThinkingOption(
      settings.data.llm.baseUrl,
      settings.data.llm.model,
      findPresetByEndpoint(settings.data.llm.baseUrl, settings.data.llm.model, 'text-llm')?.thinking,
    );

  function createWindow(): void {
    // Linux gets a solid window: see shared/platform.ts overlayAlphaSupported
    const alpha = overlayAlphaSupported(process.platform);
    win = new BrowserWindow({
      width: 940,
      height: 560,
      minWidth: 640,
      minHeight: 380,
      frame: false,
      transparent: alpha,
      backgroundColor: alpha ? '#00000000' : '#161a22',
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      resizable: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    applyStealth();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    if (VERBOSE_LOGS) {
      // Renderer console.log never reaches the terminal, which leaves every
      // renderer-side measurement (the speculative-ask fire/retract trail)
      // unmeasurable from a script. One line of forwarding fixes that, and it
      // is the same switch that already gates the main-process timings.
      win.webContents.on('console-message', (e) => {
        console.log(`[renderer] ${e.message}`);
      });
    }

    win.webContents.on('did-finish-load', () => {
      // replay cached ASR state for late-attaching renderer
      if (asr.lastReady) publishAsr(asr.lastReady);
      if (asr.lastStatus) publishAsr(asr.lastStatus);
      if (process.env.MC_AUTOSTART === '1') {
        // executeJavaScript(code, true) supplies the user gesture that
        // getDisplayMedia needs — used by the E2E smoke test.
        void win?.webContents.executeJavaScript(
          'window.__mcAutoStart && window.__mcAutoStart()',
          true,
        );
      }
      // E2E: exercise the FULL path a user takes — type in the answer box,
      // press Enter, renderer turn -> IPC -> knowledge routing -> LLM -> stream
      // -> DOM. Reports the prepared-answer hit with its latency and what the
      // pane actually rendered (KaTeX / markdown), so the knowledge-first
      // design and the formula rendering are both checkable from the console.
      if (process.env.MC_E2E_LLM) {
        const q = process.env.MC_E2E_LLM;
        const js = `(async()=>{
  const inp=document.querySelector('.answer-input input');
  if(!inp)return{ok:false,error:'answer input not found (window not painted yet?)'};
  if(inp.disabled)return{ok:false,error:'answer input disabled (no LLM key?)'};
  let kb=null;let st=null;
  for(let i=0;i<180;i++){
    st=await window.mc.ragStatus().catch(()=>null);
    if(st&&!st.enabled){kb={pairs:0,disabled:true};break;}
    try{const l=await window.mc.ragQaList();if(l&&l.length){kb={pairs:l.length};break;}}catch(_){}
    if(st&&st.state==='error'){kb={pairs:0,error:st.lastError};break;}
    await new Promise(r=>setTimeout(r,500));
  }
  if(!kb)kb={pairs:0,exhausted:true};
  const d=[];let qa=null,web=null,rid=null;let tQa=null,tFirst=null;
  const out=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{
    if(rid===null)rid=e.requestId;
    if(e.requestId!==rid)return;
    if(e.kind==='delta'){if(tFirst===null)tFirst=performance.now();d.push(e.text);}
    else if(e.kind==='qa'){qa=e.hit;tQa=performance.now();}
    else if(e.kind==='web'){web=e.sources;}
    else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join('')});}
    else if(e.kind==='error'){off();r({ok:false,error:e.message});}});});
  const t0=performance.now();
  inp.value=${JSON.stringify(q)};
  inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const res=await out;
  await new Promise(r=>setTimeout(r,400));
  const turn=[...document.querySelectorAll('.turn')].pop();
  const body=turn?turn.querySelector('.turn-body'):null;
  const dom=body?{turn:true,katex:body.querySelectorAll('.katex').length,mathErr:body.querySelectorAll('.katex-error').length,qa:!!turn.querySelector('.turn-qa'),qaText:(turn.querySelector('.turn-qa-body')?.textContent||'').slice(0,80),md:body.innerHTML.includes('**'),rawDollar:/\\$[^$]*\\$/.test(body.textContent),textLen:(body.textContent||'').length}:null;
  return {...res,q:${JSON.stringify(q)},rid,qa,web,dom,kb,rag:{enabled:st?.enabled,state:st?.state,modelKey:st?.modelKey,modelLocal:st?.modelLocal,downloadPct:st?.downloadPct,chunks:st?.chunks,bySource:st?.bySource,lastError:st?.lastError},ms:{qa:qa&&tQa!==null?Math.round(tQa-t0):null,firstToken:tFirst!==null?Math.round(tFirst-t0):null,done:Math.round(performance.now()-t0)}};
})()`;
        void win?.webContents
          .executeJavaScript(js, true)
          .then((r) => console.log('[e2e-llm]', JSON.stringify(r)))
          .catch((e) => console.log('[e2e-llm] threw', (e as Error).message));
      }
      // RAG + streaming e2e (tools/rag-e2e.mjs drives it in a throwaway
      // MC_USERDATA profile): notes → local embedder → index → semantic
      // search, then a typed question proves the text answer streams even
      // with answerWithVision on.
      if (process.env.MC_RAG_E2E) {
        const notes = [
          '问：shared_ptr 是线程安全的吗？',
          '答：引用计数的增减是线程安全的（原子操作），被管理对象的读写不是线程安全的，多线程访问对象仍需自己加锁。',
          '',
          '项目经历：ROS 2 自主探索建图。基于 Nav2 与 slam_toolbox 做前沿探索：8 连通 BFS 聚簇加 min_size 过滤，',
          '4 连通 BFS 米制距离场选目标（路径距离优于欧氏距离），净空回退保证目标点安全。',
          '关键坑：订阅 /map 必须用 transient_local + reliable 的 QoS，默认 volatile 的迟到订阅者永远收不到地图。',
        ].join('\n');
        const ragJs = `(async()=>{
  const save=await window.mc.notesSet(${JSON.stringify(notes)}).catch(e=>({error:String(e)}));
  let st=null;
  for(let i=0;i<120;i++){
    st=await window.mc.ragStatus().catch(()=>null);
    if(st&&(st.state==='ready'||st.state==='error'))break;
    await new Promise(r=>setTimeout(r,500));
  }
  const search=await window.mc.ragSearch({query:${JSON.stringify('为什么订阅 /map 话题收不到地图？')}}).catch(e=>({hits:[],ms:-1,error:String(e)}));
  const qa=await window.mc.ragQaList().catch(()=>[]);
  const inp=document.querySelector('.answer-input input');
  let answer={ok:false,error:'answer input not found'};
  if(inp&&!inp.disabled){
    const d=[];let rid=null,tFirst=null;
    const out=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{
      if(rid===null)rid=e.requestId;
      if(e.requestId!==rid)return;
      if(e.kind==='delta'){if(tFirst===null)tFirst=performance.now();d.push(e.text);}
      else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join('')});}
      else if(e.kind==='error'){off();r({ok:false,error:e.message});}});});
    const t0=performance.now();
    inp.value=${JSON.stringify('用一句话回答：一加一等于几？答案里必须包含阿拉伯数字。')};
    inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    const res=await out;
    answer={...res,firstToken:tFirst!==null?Math.round(tFirst-t0):null,done:Math.round(performance.now()-t0)};
  }
  return {save,rag:{state:st?.state,chunks:st?.chunks,modelKey:st?.modelKey,modelLocal:st?.modelLocal,lastError:st?.lastError},
    hits:(search.hits||[]).slice(0,3).map(h=>({source:h.source,ref:h.ref,score:h.score,text:(h.text||'').slice(0,60)})),
    searchMs:search.ms,qaCount:qa.length,answer};
})()`;
        void win?.webContents
          .executeJavaScript(ragJs, true)
          .then((r) => console.log('[rag-e2e]', JSON.stringify(r)))
          .catch((e) => console.log('[rag-e2e] threw', (e as Error).message));
      }
      // Multi-question answer test (tools side drives it via a JSON question
      // file): for each question, record what the KB channel retrieves and the
      // streamed answer with its timings, one [ask-test] JSON line per turn.
      if (process.env.MC_ASK_TEST) {
        const qFile = process.env.MC_ASK_TEST;
        void (async () => {
          let qs: { tag?: string; q: string }[] = [];
          try {
            qs = JSON.parse(readFileSync(qFile, 'utf8')) as { tag?: string; q: string }[];
          } catch (e) {
            console.log('[ask-test] bad question file:', (e as Error).message);
            return;
          }
          await new Promise((r) => setTimeout(r, 1500));
          for (const item of qs) {
            const js = `(async()=>{
  const q=${JSON.stringify(item.q)};
  const search=await window.mc.ragSearch({query:q}).catch(()=>({hits:[],ms:-1}));
  const inp=document.querySelector('.answer-input input');
  if(!inp||inp.disabled)return {q,error:'answer input unavailable'};
  let rid=null,tFirst=null;const d=[];
  const out=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{
    if(rid===null)rid=e.requestId;
    if(e.requestId!==rid)return;
    if(e.kind==='delta'){if(tFirst===null)tFirst=performance.now();d.push(e.text);}
    else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join(''),timings:e.timings});}
    else if(e.kind==='error'){off();r({ok:false,error:e.message});}});
    setTimeout(()=>{off();r({ok:false,error:'timeout 60s'});},60000);});
  const t0=performance.now();
  inp.value=q;
  inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const res=await out;
  return {q,ok:res.ok,error:res.error,text:res.text,timings:res.timings,
    firstTokenMs:tFirst!==null?Math.round(tFirst-t0):null,wallMs:Math.round(performance.now()-t0),
    hits:(search.hits||[]).slice(0,4).map(h=>({ref:h.ref,source:h.source,score:h.score})),searchMs:search.ms};
})()`;
            const r = await win?.webContents
              .executeJavaScript(js, true)
              .catch((e) => ({ q: item.q, error: (e as Error).message }));
            console.log('[ask-test]', JSON.stringify({ tag: item.tag, ...(r as object) }));
            await new Promise((r2) => setTimeout(r2, 800));
          }
          console.log('[ask-test] complete');
        })();
      }
      // Visual QA of the main window (same spirit as MC_SETUP_SHOT for the
      // wizard): open the settings panel, let it paint, capture a PNG.
      if (process.env.MC_MAIN_SHOT) {
        const dir = process.env.MC_MAIN_SHOT;
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const shoot = async (name: string): Promise<void> => {
          const image = await win?.webContents.capturePage();
          if (!image) return;
          mkdirSync(dir, { recursive: true });
          const file = join(dir, `${name}.png`);
          writeFileSync(file, image.toPNG());
          console.log(`[main] screenshot ${file}`);
        };
        void (async () => {
          try {
            await win?.webContents.executeJavaScript(
              'window.__mcOpenSettings && window.__mcOpenSettings()',
              true,
            );
            await wait(1200);
            await shoot('main-settings-common');
            // expand 高级 and scroll to it, so the collapsed half is reviewable too
            await win?.webContents.executeJavaScript(
              `(()=>{const p=document.querySelector('.settings');if(!p)return 0;p.querySelectorAll('details').forEach(d=>d.open=true);p.scrollTop=p.scrollHeight;return p.scrollHeight;})()`,
            );
            await wait(600);
            await shoot('main-settings-advanced');
            // the knowledge panel carries the pre-chunked knowledge-base row
            await win?.webContents.executeJavaScript(
              'window.__mcOpenGeneral && window.__mcOpenGeneral()',
              true,
            );
            await wait(1200);
            await shoot('main-settings-general');
            // the 更新检查 section is the last thing on that tab, and the install
            // strip's confirmation panel only exists after a click — so click it
            // through the DOM, the same way the panes shot drives 收起
            await win?.webContents.executeJavaScript(
              `(()=>{const p=document.querySelector('.settings');if(p){p.scrollTop=p.scrollHeight;}return p?p.scrollHeight:0;})()`,
            );
            await wait(500);
            await shoot('main-settings-general-bottom');
            await win?.webContents.executeJavaScript(
              `(()=>{const b=document.querySelector('.update-banner .btn');if(!b)return 'NO-BUTTON';b.click();return 'clicked';})()`,
              true,
            );
            await wait(700);
            await shoot('main-update-confirm');
            await win?.webContents.executeJavaScript(
              'window.__mcOpenKnowledge && window.__mcOpenKnowledge()',
              true,
            );
            await wait(1200);
            await shoot('main-knowledge');
          } catch (e) {
            console.warn('[main] screenshot failed:', (e as Error).message);
          }
        })();
      }
      /**
       * Visual QA of the resizable two-pane layout: shoot the bare window, click
       * the collapse handle, shoot again, restore, shoot once more — so the
       * lopsided split, the answer-only rail and the round trip are all
       * reviewable as real pixels. Same spirit as MC_MAIN_SHOT / MC_CONNECT_SHOT.
       */
      if (process.env.MC_PANES_SHOT) {
        const dir = process.env.MC_PANES_SHOT;
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const shoot = async (name: string): Promise<void> => {
          const image = await win?.webContents.capturePage();
          if (!image) return;
          mkdirSync(dir, { recursive: true });
          const file = join(dir, `${name}.png`);
          writeFileSync(file, image.toPNG());
          console.log(`[panes] ${name} -> ${file}`);
        };
        void (async () => {
          try {
            await wait(2500);
            await shoot('panes-split');
            console.log(
              '[panes] collapse:',
              await win?.webContents.executeJavaScript(
                `(()=>{const b=document.querySelector('.pane-collapse');if(!b)return 'NO-HANDLE';b.click();return 'clicked';})()`,
                true,
              ),
            );
            await wait(900);
            await shoot('panes-answer-only');
            console.log(
              '[panes] restore:',
              await win?.webContents.executeJavaScript(
                `(()=>{const b=document.querySelector('.pane-rail');if(!b)return 'NO-RAIL';b.click();return 'clicked';})()`,
                true,
              ),
            );
            await wait(900);
            await shoot('panes-restored');
          } catch (e) {
            console.warn('[panes] screenshot failed:', (e as Error).message);
          }
        })();
      }
      /**
       * Visual QA of the 双屏 connect window: raise it, let the QR paint, write a
       * PNG. Reviewing a layout requires seeing it, and a boolean assertion
       * cannot tell you the pairing code is clipped.
       *
       * Content protection is lifted for the capture only — capturePage() on a
       * protected window returns a black rectangle by design, which would make
       * the whole exercise useless.
       */
      if (process.env.MC_CONNECT_SHOT) {
        const dir = process.env.MC_CONNECT_SHOT;
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        void (async () => {
          try {
            const { win: w } = showConnectWindow(connectWin);
            connectWin = w;
            w.setContentProtection(false);
            await new Promise<void>((r) => {
              w.webContents.once('did-finish-load', () => r());
              setTimeout(r, 8000).unref();
            });
            await wait(1500); // let the QR and the polled state arrive
            const image = await w.webContents.capturePage();
            mkdirSync(dir, { recursive: true });
            const file = join(dir, 'connect.png');
            writeFileSync(file, image.toPNG());
            console.log(`[connect] screenshot ${file}`);
            w.setContentProtection(true);
          } catch (e) {
            console.warn('[connect] screenshot failed:', (e as Error).message);
          }
        })();
      }
      if (process.env.MC_E2E_SHOT) {
        const q = process.env.MC_E2E_SHOT;
        const js = `(async()=>{const d=[];const done=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{if(e.kind==='delta')d.push(e.text);else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join('')});}else if(e.kind==='error'){off();r({ok:false,error:e.message});}});});window.mc.shotAsk({requestId:'e2e-shot',question:${JSON.stringify(q)}});return await done;})()`;
        void win?.webContents
          .executeJavaScript(js, true)
          .then((r) => console.log('[e2e-shot]', JSON.stringify(r)))
          .catch((e) => console.log('[e2e-shot] threw', (e as Error).message));
      }
    });

    // the tray menu shows 显示/隐藏窗口, so it has to follow the real state —
    // whichever of the four hide paths was used (hotkey, 「—」, tray, IPC)
    // "where did my window go" is THE support question for a frameless,
    // taskbar-less, content-protected overlay, so both transitions are logged
    win.on('show', () => {
      console.log('[window] shown');
      refreshTray();
    });
    win.on('blur', () => {
      // Clicking back into the shared app (IDE / meeting / browser) automatically
      // restores pass-through so hovering our invisible window never touches it.
      if (interactOverride) {
        interactOverride = false;
        applyPassThrough();
        refreshTray();
      }
    });
    win.on('hide', () => {
      console.log('[window] hidden');
      interactOverride = false;
      applyPassThrough();
      refreshTray();
      noticeWindowHidden();
    });

    win.on('closed', () => {
      win = null;
    });

    if (process.env.ELECTRON_RENDERER_URL) {
      void win.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'));
    }

    // the tray belongs to the running app, not to the first-run wizard: an
    // unconfigured machine that closes the wizard must still quit (Phase 2)
    initUpdater();
    ensureTray();
    maybeAutoCheckForUpdate();
  }

  /** normal boot: warm the ASR worker, bind hotkeys, show the overlay */
  function startMainApp(): void {
    void startAsr();
    registerHotkeys();
    syncAutoLaunch();
    // warm the embedding model at launch when documents are imported, so the
    // first question recalls them without a cold-start model download
    if (knowledgeFiles.list().length > 0) void rag.ensureReady();
    // notes written before the Q&A scan existed (or by an older build) still
    // carry prepared answers — index them once, in the background, on launch
    if (rag.notes.chars > 0) {
      void (async () => {
        if (await rag.ensureReady()) {
          if (!rag.hasNotesRecords()) {
            const res = await rag.ingestNotes(rag.notes.text);
            if (res?.qa) console.log(`[rag] notes backfill: ${res.qa} prepared answers indexed`);
          }
        }
      })();
    }
    createWindow();
  }

  /**
   * First-run gate. While the wizard is up there is no ASR worker, no python
   * sidecar, no cloud connection and no LLM prewarm — an unconfigured machine
   * must not spawn anything.
   */
  function openSetupWindow(rerun = false): void {
    if (setupWin) {
      if (setupWin.isMinimized()) setupWin.restore();
      setupWin.show();
      setupWin.focus();
      return;
    }
    setupRerun = rerun;
    const w = createSetupWindow();
    setupWin = w;

    // E2E: drive the wizard->main-app handover without a human click
    if (process.env.MC_E2E_ONBOARDING_COMPLETE === '1') {
      w.webContents.on('did-finish-load', () => {
        void w.webContents.executeJavaScript('window.mcSetup.completeOnboarding({})', true);
      });
    }

    w.on('close', (e) => {
      // completion closes this window programmatically, an OS shutdown /
      // app.quit() must never be blocked by a modal, and a re-run just puts
      // the user back into a working app — no prompt in any of those cases
      if (quitting || setupRerun || settings.data.onboarding.completed) return;
      const t = T();
      const choice = dialog.showMessageBoxSync(w, {
        type: 'warning',
        title: t.setupQuitTitle,
        message: t.setupQuitTitle,
        detail: t.setupQuitMessage,
        buttons: [t.setupQuitConfirm, t.setupQuitCancel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (choice !== 0) e.preventDefault();
    });

    w.on('closed', () => {
      const wasRerun = setupRerun;
      setupWin = null;
      setupRerun = false;
      if (wasRerun) {
        // keys saved before the user backed out still have to reach the engine
        if (pendingAsrRestart) {
          pendingAsrRestart = false;
          void asr.stop().then(() => startAsr());
        }
        win?.focus();
        return;
      }
      // first-run launch closed without finishing => nothing is configured and
      // there is no other window; Phase 4 adds a tray
      if (!settings.data.onboarding.completed) app.quit();
    });
  }

  app.whenReady().then(() => {
    // users who never chose a UI language get their OS language (zh → zh, else en)
    osLang = app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en';
    settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'), cipher(), osLang);
    knowledge = new KnowledgeStore(join(app.getPath('userData'), 'knowledge.md'));
    knowledgeFiles = new KnowledgeFileStore(join(app.getPath('userData'), 'knowledge-files.json'));
    sessionStore = new SessionStore(join(app.getPath('userData'), 'sessions.json'));
    // upgrade P0: L1/L2/L3 knowledge stack — fully lazy (no worker, no disk
    // IO) until the first ingest/search; capture start warms it in background
    rag = new RagService({
      userDataDir: app.getPath('userData'),
      modelsDir: settings.data.asr.modelsDir ?? join(app.getPath('userData'), 'models'),
      getSettings: () => ({
        enabled: settings.data.rag?.enabled !== false,
        model: settings.data.rag?.model ?? 'bge-m3',
        topK: settings.data.rag?.topK ?? 5,
        minScore: settings.data.rag?.minScore ?? 0.2,
        remoteHost: settings.data.rag?.remoteHost ?? 'https://hf-mirror.com',
        kbIndex: settings.data.rag?.kbIndex ?? '',
        // KB-1 rollback. Omitting this is not a harmless default: the service
        // reads `!== false`, so a missing field means "always on" and the
        // 设置 → 知识库 → 分档注入 switch silently does nothing.
        tieredInjection: settings.data.rag?.tieredInjection !== false,
      }),
      onStatusChange: () => win?.webContents.send(IPC.ragStatusPush, rag.status()),
    });
    // Bind the pre-chunked knowledge base at boot rather than lazily on the
    // first question: it costs ~100 ms of tokenising a few hundred blocks, and
    // in exchange the settings row can state "569 块 / 69 篇" immediately and a
    // wrong or moved path is reported now instead of mid-interview.
    {
      const kbPath = (settings.data.rag?.kbIndex ?? '').trim();
      if (kbPath) {
        const r = rag.bindKb(kbPath);
        console.log(
          r.ok
            ? `[rag] KB bound at boot: ${r.chunks} chunks / ${r.docs} docs / ${r.aliases} aliases`
            : `[rag] KB at "${kbPath}" unavailable: ${r.error}`,
        );
      }
    }
    // dev/test hook: seed the dense vector index over the bound KB at boot so
    // retrieval fuses lexical+semantic without a UI click (tools/rag-e2e flow)
    if (process.env.MC_SEED_KB) {
      void rag
        .seedVectorsFromKb((d, t) => console.log(`[seed] ${d}/${t}`))
        .then((r) => console.log('[rag] KB vector seeding done:', JSON.stringify(r)));
    }
    // upgrade P3: skills — builtin (resources/skills) + user (userData/skills);
    // the resources root trick mirrors tray icons (repo root in dev)
    skills = new SkillsManager();
    skills.loadFromDirs([
      join(getResourceRoot(), 'resources', 'skills'),
      join(app.getPath('userData'), 'skills'),
    ]);

    // Electron's `audio: loopback` display-media source is Windows-only.
    // macOS/Linux use a selectable ordinary input in the renderer instead.
    if (captureKindForPlatform(process.platform) === 'loopback') {
      session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
        desktopCapturer
          .getSources({ types: ['screen'] })
          .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
          .catch((e) => {
            console.error('[main] display media handler failed:', e);
            callback({});
          });
      });
    }

    // ---- IPC ----
    ipcMain.on(IPC.capturePcm, (_e, buf: ArrayBuffer, captureTs: number, channel: 'them' | 'me') => {
      asr.sendPcm(buf, captureTs, channel === 'me' ? 'me' : 'them');
    });

    // ---- P1-6: DeepSeek prefix-cache prewarm + keep-warm while capturing ----
    // One max_tokens=1 request with the byte-identical stable prefix builds the
    // provider-side KV cache, so the first real answer prefills at 0.1x price
    // and lower latency. Re-ping when the cache would go cold (same pattern as
    // the ASR 45s keep-warm). Real answer requests refresh the cache themselves.
    const PREWARM_IDLE_MS = 4 * 60_000;
    let lastPrefix: string | null = null;
    let lastPrefixActivity = 0; // last time the answer prefix hit the provider
    let lastPrewarmMaterial: { resume?: string; jd?: string } = {};
    let keepWarmTimer: NodeJS.Timeout | null = null;

    /** llm settings baked into the stable prefix: change one mid-session and the
     * provider-side cache is cold for the new bytes */
    const PROMPT_PREFIX_KEYS = [
      'answerLang',
      'answerRichness',
      'answerExpertise',
      'personas',
      'activePersonaId',
      'promptPersona',
      'promptStyle',
      'promptExtra',
    ] as const;

    /** v1.0.1: the ONE reader of the editable prompt layers. Prewarm and real
     * requests both go through it, so their prefixes stay byte-identical */
    function promptLayers(): PromptLayers {
      const s = settings.data.llm;
      return {
        persona: s.promptPersona ?? '',
        styleOverride: s.promptStyle ?? '',
        styleDirectives: buildStyleDirectives(
          s.answerRichness ?? DEFAULT_RICHNESS,
          s.answerExpertise ?? DEFAULT_EXPERTISE,
        ),
        answerPersona: resolveActivePersona(s.personas ?? [], s.activePersonaId ?? ''),
        extra: s.promptExtra ?? '',
      };
    }

    /** same material fallback as llmAsk — prewarm MUST match real requests
     * byte-for-byte, personal notes and prompt layers included (upgrade P0) */
    function stablePrefixFor(resume?: string, jd?: string): string {
      const hasMaterial = !!(resume || jd);
      const effResume = resume || (hasMaterial ? '' : knowledge.text);
      return buildStablePrefix({
        resume: effResume,
        jd: jd ?? '',
        lang: settings.data.llm.answerLang,
        notes: rag.notes.text,
        layers: promptLayers(),
      });
    }

    async function doPrewarm(prefix: string, reason: string): Promise<void> {
      const apiKey = settings.getLlmApiKey();
      // answerWithVision no longer divert text answers: only image prompts take
      // the vision transport, so the interview stable prefix is served by the
      // primary text endpoint and is worth warming even with the flag on.
      if (!apiKey) return;
      lastPrefix = prefix;
      lastPrefixActivity = Date.now();
      try {
        const r = await chatOnce(
          { baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey },
          buildPrewarmMessages(prefix),
          { maxTokens: 1, thinking: toolNoThinking() },
        );
        console.log(
          `[prewarm] ${reason}: cache_hit=${r.usage?.prompt_cache_hit_tokens ?? '?'} cache_miss=${r.usage?.prompt_cache_miss_tokens ?? '?'} prompt=${r.usage?.prompt_tokens ?? '?'}`,
        );
      } catch (e) {
        console.warn('[prewarm] failed:', (e as Error).message);
      }
    }

    /**
     * A prompt-layer change makes the cached prefix cold the moment it lands.
     * Re-warm right away while capturing: switching 回答风格 / 应答人设
     * mid-meeting should not charge the next answer for a cold prefill.
     */
    function markPromptPrefixCold(via: string): void {
      lastPrefix = null;
      if (capturing) void doPrewarm(stablePrefixFor(lastPrewarmMaterial.resume, lastPrewarmMaterial.jd), via);
    }

    ipcMain.on(
      IPC.llmPrewarm,
      (_e, payload: { resume?: string; jd?: string; immediate?: boolean } = {}) => {
        // remembered so a settings change can re-warm the SAME bytes the
        // renderer is currently working with
        lastPrewarmMaterial = { resume: payload.resume, jd: payload.jd };
        const prefix = stablePrefixFor(payload.resume, payload.jd);
        const dirty = prefix !== lastPrefix;
        const cold = Date.now() - lastPrefixActivity >= PREWARM_IDLE_MS;
        if (!dirty && !cold) return;
        if (payload.immediate || capturing) {
          void doPrewarm(prefix, dirty ? 'dirty' : 'refresh');
        } else {
          lastPrefix = null; // mark stale; the next ▶ prewarm sees dirty and reheats
        }
      },
    );

    // ---- v1.0.1 A5: answer-persona draft + stable-prefix preview ----
    /** The renderer owns sessions.json, so main looks the material up by id —
     * the same slot fallback llmAsk uses (resume slot, then legacy single slot). */
    function materialFor(sessionId?: string): { resume?: string; jd?: string } {
      const s = sessionId ? sessionStore.load().sessions.find((x) => x.id === sessionId) : undefined;
      return { resume: s?.resumeText || s?.kbText, jd: s?.jdText };
    }

    // The editor's 只读预览 shows the bytes main would actually send next — never
    // a second copy of the assembly logic.
    ipcMain.handle(IPC.llmPromptPreview, (_e, p: { sessionId?: string } = {}) => {
      const m = materialFor(p?.sessionId);
      const prefix = stablePrefixFor(m.resume, m.jd);
      return { prefix, chars: prefix.length };
    });

    ipcMain.handle(IPC.llmPersonaDraft, async (_e, p: { sessionId?: string } = {}) => {
      const apiKey = settings.getLlmApiKey();
      if (!apiKey) return { error: T().noApiKey };
      const m = materialFor(p?.sessionId);
      const resume = (m.resume ?? '').trim() || knowledge.text.trim();
      const jd = (m.jd ?? '').trim();
      if (!resume && !jd) return { error: T().personaNoMaterial };
      try {
        const r = await chatOnce(
          { baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey },
          buildPersonaDraftMessages({ resume, jd, lang: settings.data.llm.answerLang }),
          { maxTokens: 600, temperature: 0.3, thinking: toolNoThinking() },
        );
        const text = finalizePersonaDraft(r.text);
        if (!text) return { error: T().personaDraftEmpty };
        console.log(`[persona-draft] ${text.length} chars`);
        return { text };
      } catch (e) {
        console.warn('[persona-draft] failed:', (e as Error).message);
        return { error: (e as Error).message };
      }
    });

    // last-known capture lifecycle, for the diagnostics report only
    let lastCaptureStartedAt: string | undefined;
    let lastCaptureStoppedAt: string | undefined;
    /** P0-1: latest speculative-ask counters pushed by the renderer */
    let lastSpecAskStats: SpecAskStats | undefined;

  ipcMain.on(IPC.captureStarted, () => {
    console.log('[main] capture started');
    lastCaptureStartedAt = new Date().toISOString();
    capturing = true;
    interactOverride = false;
    applyStealth(); // auto-hide: force content protection while a meeting runs
    refreshTray(); // 开始转写 -> 停止转写
    // upgrade P0: warm the RAG stack in the background (model load/download)
    // so the first retrieval does not pay the cold-start cost mid-meeting
    void rag.ensureReady();
      if (!keepWarmTimer) {
        keepWarmTimer = setInterval(() => {
          if (!capturing || !lastPrefix) return;
          if (Date.now() - lastPrefixActivity >= PREWARM_IDLE_MS) {
            void doPrewarm(lastPrefix, 'keep-warm');
          }
        }, 60_000);
      }
      companion.publishState(); // ⑦ the phone's ● 转录 follows this, not its own tap
    });
    ipcMain.on(IPC.captureStopped, () => {
      console.log('[main] capture stopped');
      lastCaptureStoppedAt = new Date().toISOString();
      capturing = false;
      applyStealth(); // restore the manual stealth preference
      refreshTray();
      if (keepWarmTimer) {
        clearInterval(keepWarmTimer);
        keepWarmTimer = null;
      }
      asr.flush();
      companion.publishState();
    });
    ipcMain.handle(IPC.settingsGet, () => publicSettings());
    // pull-based replay: renderer asks after subscribing, so instant-ready
    // cloud engines can't race the subscription (stuck "模型加载中" bug)
    ipcMain.handle(IPC.asrReplay, () => ({ ready: asr.lastReady, status: asr.lastStatus }));
    ipcMain.handle(IPC.settingsSet, (_e, patch: SettingsPatch) => {
      // captured before applyPatch so the transition can be detected
      const companionWas = !!settings.data.companion?.enabled;
      settings.applyPatch(patch);
      if (patch.companion?.enabled !== undefined) {
        syncConnectWindow(companionWas, !!patch.companion.enabled);
      }
      if (
        patch.ui?.hotkeyToggle !== undefined ||
        patch.ui?.hotkeyShot !== undefined ||
        patch.ui?.hotkeyAnswer !== undefined ||
        patch.ui?.hotkeyInteract !== undefined ||
        patch.exam?.hotkeyOpen !== undefined ||
        patch.exam?.hotkeyAsk !== undefined
      ) {
        registerHotkeys();
      }
      if (patch.ui?.stealth !== undefined || patch.ui?.passThroughInStealth !== undefined) {
        interactOverride = false;
        applyStealth();
      }
      // turning installing on or off changes which menu entries and which banner
      // exist, so the two surfaces that show them have to be re-read
      if (patch.update?.autoUpdate !== undefined) {
        const on = settings.data.update?.autoUpdate === true;
        console.log(`[updater] autoUpdate=${on}`);
        // turning the switch off is how a user aborts a download they just
        // started; hiding the strip while 118 MB keeps arriving would be the
        // worst kind of quiet
        if (!on) updater?.cancel();
        publishUpdaterState();
      }
      // A prompt-layer change makes the cached prefix cold the moment it lands.
      if (patch.llm && PROMPT_PREFIX_KEYS.some((k) => patch.llm![k] !== undefined)) {
        markPromptPrefixCold('settings');
      }
      // the tray menu is a snapshot: rebuild it in the newly chosen language
      if (patch.ui?.lang !== undefined) refreshTray();
      if (patch.ui?.autoLaunch !== undefined) applyAutoLaunch(patch.ui.autoLaunch);
      // turning the bridge on/off, or changing its port or TLS mode, rebinds it.
      // Not awaited: a phone toggle must never delay the settings round-trip,
      // and a port collision surfaces as state().error rather than a throw.
      if (patch.companion) void companion.apply();
      // backend/cloud change => rebuild the ASR worker with the new engine.
      // language alone can hot-update without a restart.
      if (
        patch.asr &&
        (patch.asr.backend !== undefined ||
          patch.asr.cloud !== undefined ||
          patch.asr.realtime !== undefined ||
          patch.asr.localRealtime !== undefined ||
          // P1-1: the term list is sent at session open, so a change only takes
          // effect on a rebuilt engine — without this the switch looks dead
          patch.asr.glossary !== undefined ||
          // P0-2/P1-2: worker-init options, read only when the engine is built
          patch.asr.streamMode !== undefined ||
          patch.asr.localCorrection !== undefined)
      ) {
        // While the wizard is up the engine must NOT be rebuilt per key save:
        // on a first run nothing is configured yet (a restart would spawn the
        // local python sidecar the user never agreed to), and in a re-run it
        // would bounce the live engine once per card. The wizard writes its
        // plan as one final patch; the restart happens exactly once after it.
        if (setupWin || !settings.data.onboarding.completed) pendingAsrRestart = true;
        else void asr.stop().then(() => startAsr());
      } else if (patch.asr?.language) {
        asr.setLanguage(patch.asr.language);
      }
      // ⑦ a desktop-side change to one of the four `st` fields is a phone-side
      // change too — the panel recolours without being told by the click
      companion.publishState();
      return publicSettings();
    });
    // ---- first-run wizard state (settings v2) ----
    let wizardReadyLogged = false;
    ipcMain.handle(IPC.onboardingGet, (e) => {
      // one-shot boot marker: the wizard's own renderer reached main, which
      // proves setup.html loaded, its module graph ran and the setup preload
      // bridge is live. tools/packaged-smoke.mjs asserts it.
      if (!wizardReadyLogged && setupWin && e.sender === setupWin.webContents) {
        wizardReadyLogged = true;
        console.log(SETUP_READY_MARKER);
      }
      return settings.getOnboarding();
    });
    ipcMain.handle(IPC.onboardingSaveProgress, (_e, patch: OnboardingProgressPatch = {}) =>
      settings.saveOnboardingProgress(patch ?? {}),
    );
    ipcMain.handle(IPC.onboardingComplete, (_e, payload: OnboardingCompletePayload = {}) => {
      const state = settings.completeOnboarding(payload ?? {});
      // create the main window BEFORE closing the wizard: closing the last
      // window first would fire window-all-closed and quit the app mid-handover
      if (!win) {
        // startMainApp() already builds the engine from the finished settings
        startMainApp();
      } else if (pendingAsrRestart) {
        // re-run: the main window kept running, so apply the deferred rebuild
        void asr.stop().then(() => startAsr());
      }
      pendingAsrRestart = false;
      setupWin?.close();
      return state;
    });
    // main window -> "重新运行配置向导" / the upgrade notice
    ipcMain.handle(IPC.onboardingRerun, () => {
      openSetupWindow(true);
      return true;
    });

    // ---- app shell services (wizard + main window) ----
    // The renderer never navigates: window.open is denied and will-navigate is
    // prevented, so documentation links come back here to be validated.
    ipcMain.handle(IPC.externalOpen, (_e, url: unknown) => openExternalUrl(url));
    // read on an explicit paste-button click only — never polled
    ipcMain.handle(IPC.clipboardReadText, () => clipboard.readText());
    ipcMain.handle(
      IPC.appGetInfo,
      (): AppInfo => ({
        version: app.getVersion(),
        platform: process.platform,
        packaged: app.isPackaged,
      }),
    );

    // ---- provider connection tests (Phase 3) ----
    // Runs ONLY on an explicit user action from the wizard or Settings. The
    // candidate key lives in a local const for the duration of one call: it is
    // never persisted here, never logged, and never travels back to the
    // renderer inside the result.
    ipcMain.handle(
      IPC.providerTest,
      async (_e, incoming: ProviderTestRequest): Promise<ProviderTestResult> => {
        const req = incoming ?? ({} as ProviderTestRequest);
        const apiKey = resolveTestApiKey(req, (slot) => settings.getApiKeyForSlot(slot));
        // the plaintext candidate stops here: everything downstream sees a
        // request without it, and the key only as a separate argument
        const request = withoutCandidateKey(req);
        const result = await runProviderTest(
          { ...request, language: request.language ?? settings.data.asr.language },
          apiKey,
        );
        // one dedicated write; applyPatch() would restart the ASR engine
        if (request.slot) {
          settings.recordVerification(request.slot, {
            lastTestAt: new Date().toISOString(),
            lastTestOk: result.ok,
            lastTestCode: result.code,
            latencyMs: result.latencyMs,
          });
        }
        if (!result.ok) {
          recordDiagnosticError(
            `provider-test/${request.capability}`,
            `${result.code} (${request.providerId} ${request.model})`,
          );
        }
        console.log(
          `[provider-test] ${request.capability} ${request.providerId} -> ${result.code} (${result.latencyMs ?? '?'}ms)`,
        );
        return result;
      },
    );

    // P0-1: the counters that justify the speculative-ask default. The renderer
    // applies planAsk, so it is the only place that sees fired/replaced; this
    // handler just remembers the latest snapshot for the report. Clamped in the
    // report builder, so a garbage payload can never corrupt a support file.
    ipcMain.on(IPC.specAskStats, (_e, stats: unknown) => {
      if (stats && typeof stats === 'object') lastSpecAskStats = stats as SpecAskStats;
    });

    // ---- local diagnostics (Phase 3) ----
    // Purely local: built on request, returned to the renderer for the user to
    // copy. Nothing is uploaded, nothing is written to disk, and the builder
    // never receives a key, a transcript or any knowledge-base text.
    const pythonProbe = new LocalPythonProbe(() =>
      resolvePython(pythonCandidates(getResourceRoot())),
    );

    ipcMain.handle(IPC.diagnosticsGet, (): string => {
      pythonProbe.start(); // background; 'unknown' until it settles
      const ready = asr.lastReady?.kind === 'ready' ? asr.lastReady : null;
      const status = asr.lastStatus?.kind === 'status' ? asr.lastStatus : null;
      return buildDiagnosticsReport({
        appVersion: app.getVersion(),
        packaged: app.isPackaged,
        platform: process.platform,
        arch: process.arch,
        osRelease: release(),
        electronVersion: process.versions.electron,
        nodeVersion: process.versions.node,
        uiLang: osLang,
        settings: settings.data,
        weakCrypto: settings.getPublic().weakCrypto,
        knowledgeChars: knowledge.chars,
        capture: {
          active: capturing,
          lastStartedAt: lastCaptureStartedAt,
          lastStoppedAt: lastCaptureStoppedAt,
        },
        asr: {
          ready: !!ready,
          ep: ready?.ep,
          gpuSuspect: ready?.gpuSuspect,
          state: status?.state,
        },
        localPython: pythonProbe.status,
        specAsk: lastSpecAskStats,
        errors: recentDiagnosticErrors(),
        generatedAt: new Date(),
      });
    });

    ipcMain.handle(IPC.logsOpenFolder, async (): Promise<boolean> => {
      // userData holds settings.json, sessions.json and knowledge.md -- the
      // exact folder a user needs when asked to check or wipe their data
      const err = await shell.openPath(app.getPath('userData'));
      if (err) console.warn('[diagnostics] could not open the data folder:', err);
      return err === '';
    });

    ipcMain.handle(IPC.knowledgeImport, async () => {
      const r = await dialog.showOpenDialog({
        title: T().kbImportTitle,
        filters: [{ name: T().docFilter, extensions: [...DOC_EXTENSIONS] }],
        properties: ['openFile'],
      });
      if (!r.canceled && r.filePaths[0]) {
        const file = r.filePaths[0];
        await importGlobalKnowledge(file, {
          set: (text) => knowledge.setFromText(text),
          ingest: (text) =>
            rag.ingest({ text, source: 'knowledge', ref: basename(file), replace: true }),
          parse: extractDocText,
          log: (msg) => console.log(msg),
        });
      }
      return { chars: knowledge.chars };
    });
    ipcMain.handle(IPC.knowledgeClear, () => {
      knowledge.clear();
      const dropped = rag.clearSource('knowledge');
      if (dropped) console.log(`[rag] knowledge clear: dropped ${dropped} chunks`);
      return { chars: knowledge.chars };
    });

    // ---- document library (multi-file knowledge base) ----
    // Import many files / a whole directory into the L3 semantic-recall index
    // (source 'doc', one ref per file) so answers recall them by relevance
    // instead of stuffing everything into the always-in-context prompt.
    // The walk / ref / ingest rules live in electron/rag/library.ts, where they
    // are unit-tested; this is the wiring to the real parser and index.
    const library = createLibraryImporter({
      manifest: knowledgeFiles,
      extract: extractDocText,
      ingest: (req) => rag.ingest(req),
      stat: (path) => {
        try {
          const s = statSync(path);
          return { mtimeMs: s.mtimeMs, size: s.size };
        } catch {
          return null;
        }
      },
      now: () => new Date(),
      summarize: ({ ref, text, name }) => rag.summarizeDocument(ref, text, name),
      log: (m) => console.log(m),
      onProgress: (p) => {
        if (win && !win.isDestroyed()) win.webContents.send(IPC.knowledgeImportProgress, p);
      },
    });

    ipcMain.handle(IPC.knowledgeImportFiles, async (): Promise<KnowledgeImportResult> => {
      const r = await dialog.showOpenDialog({
        title: T().kbImportFilesTitle,
        filters: [{ name: T().docFilter, extensions: [...LIBRARY_EXTENSIONS] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (r.canceled || !r.filePaths.length) {
        return emptyImportResult();
      }
      const out = await library.ingestFiles(r.filePaths);
      // one write for the whole batch: ingest only queued a save per chunk
      rag.flushPersist();
      return out;
    });

    ipcMain.handle(IPC.knowledgeImportDir, async (): Promise<KnowledgeImportResult> => {
      const r = await dialog.showOpenDialog({
        title: T().kbImportDirTitle,
        properties: ['openDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) {
        return emptyImportResult();
      }
      const files: string[] = [];
      library.walk(r.filePaths[0], files);
      if (!files.length) {
        return emptyImportResult();
      }
      const out = await library.ingestFiles(files, r.filePaths[0]);
      rag.flushPersist();
      return out;
    });

    ipcMain.handle(IPC.knowledgeFilesList, (): KnowledgeFilesState => knowledgeFiles.state());

    ipcMain.handle(IPC.knowledgeRemoveFile, (_e, ref: string): KnowledgeFilesState => {
      knowledgeFiles.remove(ref);
      const dropped = rag.removeDocument(ref);
      if (dropped) console.log(`[knowledge-files] removed "${ref}": dropped ${dropped} chunks`);
      return knowledgeFiles.state();
    });

    ipcMain.handle(IPC.knowledgeFilesClear, (): KnowledgeFilesState => {
      knowledgeFiles.clear();
      const dropped = rag.clearSource('doc');
      if (dropped) console.log(`[knowledge-files] cleared library: dropped ${dropped} chunks`);
      return knowledgeFiles.state();
    });
    ipcMain.handle(IPC.knowledgePick, async (_e, slot: 'resume' | 'jd' = 'resume', sessionId?: string) => {
      const r = await dialog.showOpenDialog({
        title: slot === 'jd' ? T().pickJdTitle : T().pickResumeTitle,
        filters: [{ name: T().docFilter, extensions: [...DOC_EXTENSIONS] }],
        properties: ['openFile'],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      try {
        // deterministic parse (mammoth / pdf-parse) — no LLM in the loop;
        // '' for scanned PDFs, the renderer warns the user
        const text = await extractDocText(r.filePaths[0]);
        // upgrade P0: session material also lands in the vector index
        void rag.ingestSessionMaterial(slot, sessionId, basename(r.filePaths[0]), text);
        return { name: basename(r.filePaths[0]), text, chars: text.length };
      } catch (e) {
        console.error('[knowledge] pick failed:', (e as Error).message);
        return null;
      }
    });
    // removing a session's resume/JD must also drop its indexed chunks and the
    // prepared Q&A parsed from them, or a replaced document keeps answering
    ipcMain.handle(IPC.knowledgeDropSlot, (_e, p: { slot: 'resume' | 'jd'; sessionId?: string }) => {
      const slot = p?.slot === 'jd' ? 'jd' : 'resume';
      const dropped = rag.dropSessionSlot(slot, p?.sessionId);
      if (dropped) console.log(`[rag] ${slot} cleared: dropped ${dropped} chunks`);
      return { dropped };
    });
    ipcMain.handle(IPC.sessionsLoad, async () => {
      await sessionStore.flush();
      return sessionStore.load();
    });
    ipcMain.on(IPC.sessionsSave, (_e, data) => {
      // The renderer owns this file, but the payload arrives as `unknown` and
      // the phone-facing snapshot below dereferences it on every `st` echo —
      // so a malformed write is refused here rather than thrown later.
      const file = asSessionsFile(data);
      if (!file) {
        console.warn('[sessions] ignored a malformed sessionsSave payload');
        return;
      }
      // the renderer owns the session lifecycle; keep the shot pipeline's
      // fallback session pointer fresh (it fires from a hotkey, no payload)
      if (file.currentId) lastKnownSessionId = file.currentId;
      // ⑦ the phone's `st.session` and `hx` snapshot are read from here, so the
      // bridge never has to touch sessions.json while a command is in flight
      ctlSessions = file;
      void sessionStore.saveAsync(file);
      companion.publishState();
    });
    // ⑦ `continuous` lives in the renderer; main only learns it second-hand
    ipcMain.on(IPC.companionContinuous, (_e, on: unknown) => {
      ctlContinuous = !!on;
      companion.publishState();
    });
    // the renderer owns the JSON file, so a delete has to also reach the vector
    // index: otherwise the session's resume/JD/facts keep answering questions
    ipcMain.handle(IPC.sessionDelete, (_e, sessionId: string) => {
      const id = String(sessionId ?? '');
      if (!id) return { dropped: 0 };
      // Invalidate any in-flight memo LLM call and speculative prefetch for
      // this session so late results cannot write facts back into a deleted KB.
      sessionMemoEpoch.set(id, (sessionMemoEpoch.get(id) ?? 0) + 1);
      specCache.clear();
      const dropped = rag.dropSession(id);
      if (dropped) console.log(`[rag] session deleted: dropped ${dropped} chunks`);
      return { dropped };
    });

    // ---- upgrade P0: RAG knowledge layers + L2 notes IPC ----
    ipcMain.handle(IPC.ragStatus, () => rag.status());
    ipcMain.handle(IPC.ragSearch, async (_e, p: { query: string; sessionId?: string }) => {
      const r = await rag.searchForUi(String(p?.query ?? ''), p?.sessionId);
      return { hits: r.hits, ms: r.ms };
    });
    ipcMain.handle(IPC.ragReindex, async (_e, p: { model?: string } = {}) => {
      if (p?.model) settings.applyPatch({ rag: { model: p.model } });
      const r = await rag.reindex();
      console.log(`[rag] reindex finished: ${r.records} records, failed=${r.failed}`);
      return rag.status();
    });
    /**
     * Bind a pre-chunked knowledge base. The dialog returns a folder; loading is
     * attempted immediately so the UI can report "569 块 / 69 篇" or the reason
     * it failed, rather than the user finding out mid-interview that nothing was
     * ever read. A cancel returns null and leaves the binding untouched.
     */
    ipcMain.handle(IPC.ragBindKb, async (): Promise<ReturnType<typeof rag.status> | null> => {
      const r = await dialog.showOpenDialog({
        title: T().kbBindTitle,
        properties: ['openDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      const dir = r.filePaths[0];
      const res = rag.bindKb(dir);
      if (res.ok) {
        settings.applyPatch({ rag: { kbIndex: dir } });
        console.log(`[rag] KB bound: ${dir} (${res.chunks} chunks / ${res.docs} docs / ${res.aliases} aliases)`);
      } else {
        console.warn(`[rag] KB bind failed: ${res.error}`);
      }
      // the status carries res.error through kb.error, so the panel can show
      // the failure next to the path instead of reverting silently
      const st = rag.status();
      return res.ok ? st : { ...st, kb: { ...st.kb, configured: dir, loaded: false, error: res.error } };
    });
    ipcMain.handle(IPC.ragUnbindKb, () => {
      rag.unbindKb();
      settings.applyPatch({ rag: { kbIndex: '' } });
      console.log('[rag] KB unbound');
      return rag.status();
    });
    /**
     * One-click KB build: batch-select files/folders, extract + structural
     * chunking in main, optional keyword/alias assist through the configured
     * chat key (no embeddings API needed), then bind the produced index. The
     * curated KB stays on disk — the bind button above switches back to it.
     */
    ipcMain.handle(IPC.autoKbBuild, async (): Promise<ReturnType<typeof buildAutoKb> | null> => {
      const r = await dialog.showOpenDialog({
        title: T().autoKbTitle,
        properties: ['openFile', 'openDirectory', 'multiSelections'],
        filters: [{ name: T().docFilter, extensions: [...LIBRARY_EXTENSIONS] }],
      });
      if (r.canceled || !r.filePaths.length) return null;
      const apiKey = settings.getLlmApiKey();
      const res = await buildAutoKb({
        paths: r.filePaths,
        outRoot: join(app.getPath('userData'), 'auto-kb'),
        llm: apiKey
          ? { baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey }
          : null,
        onProgress: (p) => {
          if (win && !win.isDestroyed()) win.webContents.send(IPC.autoKbProgress, p);
        },
      });
      if (res.ok) {
        settings.applyPatch({ rag: { kbIndex: res.dir } });
        rag.bindKb(res.dir);
        console.log(`[rag] auto KB built: ${res.chunks} chunks / ${res.docs} docs (llmAssisted=${res.llmAssisted})`);
      } else {
        console.warn(`[rag] auto KB build failed: ${res.error}`);
      }
      return res;
    });
    // Dense-index seeding: embed the bound KB so retrieval fuses lexical +
    // semantic. Fixes cross-domain lexical collisions (costmap↔C++ map) that
    // hurt answer accuracy; one record per chunk, idempotent.
    ipcMain.handle(IPC.ragSeedVectors, async (): Promise<{ records: number; failed: boolean }> => {
      const r = await rag.seedVectorsFromKb((done, total) => {
        if (win && !win.isDestroyed()) win.webContents.send(IPC.ragSeedProgress, { done, total });
      });
      console.log(`[rag] KB vector seeding: ${r.records} records, failed=${r.failed}`);
      return r;
    });
    // the pairs a direct hit can serve — read from the live index, no embedding
    ipcMain.handle(IPC.ragQaList, (_e, p: { sessionId?: string } = {}) =>
      rag.listQa(p?.sessionId),
    );
    ipcMain.handle(IPC.notesGet, () => ({
      text: rag.notes.text,
      chars: rag.notes.chars,
      maxChars: 8000,
    }));
    ipcMain.handle(IPC.notesSet, (_e, p: { text: string }) => {
      const res = rag.notes.setNotes(String(p?.text ?? ''));
      // notes ride the stable prefix → cold the instant they change, and
      // re-warm right away when capturing (same rule as a style/persona edit)
      if (res.ok) markPromptPrefixCold('notes');
      // their 问:/答: blocks are prepared answers: keep the direct-hit records
      // in step with the text (replace-semantics on ref 'notes')
      if (res.ok) void rag.ingestNotes(rag.notes.text);
      return res;
    });
    ipcMain.handle(IPC.skillsList, () =>
      skills.list().map((s) => ({ name: s.name, trigger: s.trigger, description: s.description })),
    );

    // ---- 做题模式 (exam mode): screen → bank → answer ----
    // Staged so the cheapest trustworthy source answers first: a bank hit is
    // final for objective questions (no model, ~ms), the model only ever adds
    // explanation or handles what the bank does not have, and the web is the
    // last resort. Nothing here reads the interview session or the RAG index.
    const examControllers = new Map<string, AbortController>();

    /**
     * The session the renderer last asked about (llmAsk / speculative
     * prefetch). The whole-screen shot hotkey is main-initiated and carries no
     * session, so the exam pipeline borrows this id to give the shot the same
     * RAG material the spoken questions get.
     */
    let lastKnownSessionId = '';

    const examSend = (ev: ExamEvent): void => {
      if (examWin && !examWin.isDestroyed()) examWin.webContents.send(IPC.examEvent, ev);
      // The phones are a second audience for the same event, not a second
      // pipeline: the exam window may be closed, hidden or stealth and the
      // companion still gets everything.
      companion.publishExam(ev);
    };

    const examStatusView = (): ExamStatusView => ({
      scanning: examBanks.status.scanning,
      current: examBanks.status.current,
      banks: examBanks.reports().map((r) => ({
        subMode: r.subMode,
        dir: r.dir,
        entries: r.entries,
        mc: r.mc,
        unanswered: r.unanswered,
        files: r.files,
        scanned: r.parsed,
        ms: r.ms,
        skipped: r.skipped,
        duplicates: r.duplicates,
        conflicts: r.conflicts,
      })),
      table: examBanks.statusTable(),
    });

    const bankView = (entry: BankEntry, subMode: ExamSubMode, score: number): ExamBankCandidateView => ({
      subMode,
      stem: entry.stem,
      options: entry.options,
      answer: entry.answer,
      answerKey: entry.answerKey,
      explanation: entry.explanation,
      ref: entry.ref,
      section: entry.tags[0],
      score,
    });

    /**
     * Can the screen be read at all? Two independent paths exist (local OCR,
     * vision model) and neither is guaranteed to be set up, so say which is
     * missing instead of reporting 「no question found」 when the real problem is
     * that nothing can read the capture.
     */
    const examScreenReadable = (): { why?: string } => {
      const ocrWanted = settings.data.vision.ocrPrefilter && settings.data.exam?.preferOcr !== false;
      if (ocrWanted && isOcrConfigured()) return {};
      if (settings.getVisionConfig()) return {};
      const l = settings.data.llm;
      // Name the actual gap. Vision now inherits the text provider, so the
      // common cause is not "no vision key" but "the text provider has no
      // vision preset in the catalog" — a different fix, and the user should
      // not go looking for a field that is already filled.
      return {
        why: !l.baseUrl || !settings.getLlmApiKey()
          ? T().noModelAny
          : T().noModelVision(l.baseUrl),
      };
    };

    /** the vision model reads the capture; local OCR is tried first when set up */
    const readScreen = async (
      imageDataUrl: string,
      ac: AbortController,
      wholeScreen = false,
    ): Promise<{ text: string; via: 'ocr' | 'vision'; ambiguous?: string } | null> => {
      if (!wholeScreen && settings.data.vision.ocrPrefilter && settings.data.exam?.preferOcr !== false) {
        // OCR of a whole desktop reads every window on it, so it is only used
        // for the cropped region where "all the text here" really is the stem.
        const ocr = await ocrDataUrl(imageDataUrl);
        if (ocr.ok && decideRoute(ocr.text) === 'text') return { text: ocr.text, via: 'ocr' };
      }
      const vision = settings.getVisionConfig();
      if (!vision) return null;
      const text = await visionChat(
        { baseUrl: vision.baseUrl, model: vision.model, apiKey: vision.apiKey, proxyUrl: vision.proxyUrl },
        withScreenImage(buildTranscribeMessages(wholeScreen), imageDataUrl),
        ac.signal,
      );
      let clean = text.trim();
      if (!clean || /NO_QUESTION/.test(clean)) return null;
      // The reader was told to flag a second plausible question instead of
      // silently merging or guessing. Surfacing it is the difference between a
      // wrong answer with confidence and a wrong answer the user can catch.
      const am = clean.match(/^AMBIGUOUS:\s*(.+)$/m);
      const ambiguous = am?.[1]?.trim();
      if (am) clean = clean.replace(am[0], '').trim();
      return { text: clean, via: 'vision', ...(ambiguous ? { ambiguous } : {}) };
    };

    // The check round rides on the answer it reviews: one slot for the last
    // answered question, per-request round counters, and notes from earlier
    // rounds fed back so round 3 does not re-report round 2.
    let lastExam: { requestId: string; question: string; subMode: ExamSubMode; answer: string; at: number } | undefined;
    const checkNotes = new Map<string, string[]>();
    const checkTurns = new Map<string, number>();
    /**
     * Rounds currently spending tokens, by requestId. The guard lives here rather
     * than behind a button, because this is where the money is spent: a second
     * concurrent round for the same answer would `examControllers.set(requestId)`
     * over the first one, orphaning an abort handle the user can no longer reach
     * (so 停止 would cancel the NEW round and let the old one keep streaming).
     * Both entry points share it — the auto round after `done` and a manual
     * press of 再检查一遍 — and neither UI can be trusted to gate itself.
     */
    const checkRunning = new Set<string>();

    const runExamCheck = async (
      requestId: string,
      turn: number,
      hint?: string,
    ): Promise<void> => {
      if (checkRunning.has(requestId)) {
        console.log(`[exam] check turn=${turn} ignored — a round for ${requestId} is still running`);
        return;
      }
      if (!lastExam || lastExam.requestId !== requestId) {
        examSend({ requestId, kind: 'note', text: T().examCheckNoContext });
        return;
      }
      // claim the turn here, behind every guard that says this round is really
      // starting: the auto round (turn 1) never used to touch checkTurns, so a
      // first manual press printed 第 2 轮 on the first visible card. Math.max
      // keeps a racing caller from ever moving the counter backwards.
      checkTurns.set(requestId, Math.max(checkTurns.get(requestId) ?? 0, turn));
      const llmKey = settings.getLlmApiKey() ?? '';
      if (!llmKey && settings.data.llm.providerId !== 'ollama') {
        examSend({ requestId, kind: 'check', turn, verdict: 'unknown', note: T().noApiKey, ms: 0 });
        return;
      }
      const ac = new AbortController();
      examControllers.set(requestId, ac);
      checkRunning.add(requestId);
      const t0 = Date.now();
      let raw = '';
      try {
        const messages = buildExamCheckMessages({
          question: lastExam.question,
          answer: lastExam.answer,
          hint,
          priorNotes: checkNotes.get(requestId) ?? [],
        });
        const r = await chatStream(
          { baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey: llmKey },
          messages,
          { onDelta: (t) => examSend({ requestId, kind: 'checkDelta', turn, text: t }) },
          ac.signal,
          { temperature: 0.2 },
        );
        raw = r.text;
        const parsed = parseCheckOutput(raw);
        const ms = Date.now() - t0;
        examSend({ requestId, kind: 'check', turn, verdict: parsed.verdict, note: parsed.note, ms });
        if (parsed.verdict === 'fix') {
          examSend({ requestId, kind: 'checkDone', turn, text: parsed.revision });
          if (parsed.note) checkNotes.set(requestId, [...(checkNotes.get(requestId) ?? []), `第 ${turn} 轮：${parsed.note}`]);
        }
        console.log(`[exam] check turn=${turn} verdict=${parsed.verdict} ms=${ms} chars=${raw.length}`);
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        examSend({ requestId, kind: 'check', turn, verdict: 'unknown', note: `${T().examCheckFailed}: ${(e as Error).message}`.slice(0, 300), ms: Date.now() - t0 });
      } finally {
        examControllers.delete(requestId);
        checkRunning.delete(requestId);
      }
    };

    /**
     * The whole 做题 answer pipeline: screen → read → bank → (RAG material) →
     * model → web. Named (rather than inline in the IPC handler) because the
     * companion bridge drives the exact same pipeline headlessly — a phone-only
     * press of the ask hotkey must produce the identical answer, and a copy of
     * this body would be a second set of gates to drift. Every result leaves
     * through `send`, which fans out to the exam window, the phones, and — for
     * main-initiated shot requests (`payload.shot`) — the main window's turn
     * surface. A shot request has no owning window, so it opens with `begin`:
     * without it the exam window's requestId filter silently dropped the lot.
     */
    const runExamAsk = async (payload: ExamAskPayload): Promise<void> => {
      const t0 = Date.now();
      const send = (ev: ExamEvent): void => {
        examSend(ev);
        if (payload.shot && win && !win.isDestroyed()) win.webContents.send(IPC.examEvent, ev);
      };
      if (payload.shot) send({ requestId: payload.requestId, kind: 'begin' });
      const sendErr = (message: string): void =>
        send({ requestId: payload.requestId, kind: 'error', message });
      const ac = new AbortController();
      examControllers.set(payload.requestId, ac);
      const ms: Record<string, number> = {};
      try {
        // 1. the question as text
        let question = (payload.question ?? '').trim();
        let readVia: 'ocr' | 'vision' = 'vision';
        if (!question && payload.imageDataUrl) {
          send({ requestId: payload.requestId, kind: 'stage', stage: 'reading' });
          const canRead = examScreenReadable();
          const read =
            canRead.why === undefined
              ? await readScreen(payload.imageDataUrl, ac, !!payload.wholeScreen)
              : null;
          if (!read) {
            // two different failures, and the user needs to know which one: no
            // OCR/vision configured at all (a setup gap they can fix), versus a
            // capture that genuinely held no question — an empty `done` read as
            // a dead pipeline, so both now surface as an explicit error
            if (canRead.why) sendErr(canRead.why);
            else sendErr(payload.wholeScreen ? T().shotNoQuestionWhole : T().shotNoQuestionRegion);
            return;
          }
          question = read.text;
          readVia = read.via;
          ms.read = Date.now() - t0;
          if (read.ambiguous) {
            send({
              requestId: payload.requestId,
              kind: 'note',
              text: T().shotAmbiguous(read.ambiguous),
            });
          }
        }
        if (!question) {
          sendErr(payload.wholeScreen ? T().shotNoQuestionWhole : T().shotNoQuestionRegion);
          return;
        }
        send({
          requestId: payload.requestId,
          kind: 'question',
          text: question,
          via: payload.question ? 'typed' : readVia,
        });

        // 2. look it up in the bound banks
        send({ requestId: payload.requestId, kind: 'stage', stage: 'searching' });
        const screen = parseSingleQuestion(question);
        const asked = screen.stem || question;
        // settings is the truth (spec §4.3): the phone can flip the sub-mode
        // without touching any window's local picker state — payload.subMode
        // stays the fallback for a ask whose settings write has not landed yet
        let subMode: ExamSubMode = settings.data.exam?.subMode ?? payload.subMode;
        let verdict = examBanks.search(subMode, asked);
        if (verdict.mode === 'none') {
          // the user can leave 其他 on; the first bank that answers wins
          const alt = examBanks.searchAll(asked).find((x) => x.verdict.mode !== 'none');
          if (alt) {
            subMode = alt.mode;
            verdict = alt.verdict;
          }
        }
        ms.bank = Date.now() - t0 - (ms.read ?? 0);

        // shared with the audit harness: exact stem + objective entry + a letter
        // that anchors onto the screen + nothing contradicting it, or no free
        // answer at all (the model gets the bank as context instead)
        const wantsExplanation = !!(payload.instruction ?? '').trim() || !!payload.priorAnswer;
        const screenOptions = screen.options.map((o) => o.text);
        const decision = decideBankAnswer(verdict, screenOptions, { wantsExplanation });
        const best = decision.best;
        let bankBlock: string | undefined;
        let hitView: ExamBankCandidateView | undefined;
        let letter: string | undefined = decision.letter;
        if (best) {
          hitView = bankView(best.entry, subMode, best.score);
          bankBlock = formatBankBlock(best, screenOptions);
        }
        // a choice card needs at least two candidates; one is not a choice
        if (
          verdict.mode !== 'none' &&
          best &&
          decision.near.length > 1 &&
          (best.confidence !== 'exact' || decision.disagree)
        ) {
          send({
            requestId: payload.requestId,
            kind: 'ambiguous',
            candidates: decision.near.map((h) => bankView(h.entry, subMode, h.score)),
          });
        }

        // 3. an EXACT bank stem on an objective question IS the answer — say so
        // at once. Anything weaker goes through the model with the bank as
        // authority: a near-miss printed as a certainty would be answered wrong.
        const exactObjective = decision.direct;
        if (hitView && verdict.mode === 'bank' && exactObjective && !wantsExplanation) {
          send({ requestId: payload.requestId, kind: 'bank', hit: hitView, letter });
          ms.total = Date.now() - t0;
          send({
            requestId: payload.requestId,
            kind: 'done',
            text: hitView.answer,
            origin: 'bank',
            ms,
          });
          // recorded for a manual re-check only — shouldRunCheck refuses this
          // answer for the auto round, the bank is already the certainty here
          lastExam = { requestId: payload.requestId, question, subMode, answer: hitView.answer, at: Date.now() };
          return;
        }
        if (hitView) send({ requestId: payload.requestId, kind: 'bank', hit: hitView, letter });

        // 4. model answer (bank as authority/hint), web only when the bank was silent
        send({ requestId: payload.requestId, kind: 'stage', stage: 'thinking' });
        const llmKey = settings.getLlmApiKey() ?? '';
        const llmCfg: LlmConfig = {
          baseUrl: settings.data.llm.baseUrl,
          model: settings.data.llm.model,
          apiKey: llmKey,
        };
        if (!llmKey && settings.data.llm.providerId !== 'ollama') {
          ms.total = Date.now() - t0;
          // the bank hit above is still a complete answer for the user
          if (hitView) {
            send({ requestId: payload.requestId, kind: 'done', text: hitView.answer, origin: 'bank', ms });
            // this answer is on screen and re-checkable: an unrecorded lastExam
            // answered 还没有可复核的答案 right after the answer appeared
            lastExam = { requestId: payload.requestId, question, subMode, answer: hitView.answer, at: Date.now() };
            return;
          }
          sendErr(T().noApiKey);
          return;
        }
        // local knowledge second: the bank was silent, so try the session's
        // RAG material (the same knowledge base spoken questions get). Only
        // when both local sources came up empty does the web get consulted —
        // and an unconfigured web must not read as a dead pipeline.
        let ragBlock: string | undefined;
        /** KB-1: the retrieval tier, so the material block is worded honestly */
        let shotRagTier: TierPlan | undefined;
        if (!hitView && lastKnownSessionId && rag.status().state === 'ready') {
          try {
            const rr = await rag.retrieve(asked, lastKnownSessionId);
            shotRagTier = rr.tier;
            const topQa = rr.qa[0];
            if (topQa) ragBlock = `【知识库问答】${topQa.question}\n${topQa.answer}`;
            else if (rr.hits.length)
              ragBlock = rr.hits.map((h) => `[${h.source}${h.ref ? '|' + h.ref : ''}] ${h.text}`).join('\n');
          } catch {
            // a failed retrieval is just "local said nothing"; the model still answers
          }
          if (ragBlock) console.log(`[shot] rag context ${ragBlock.length} chars (session ${lastKnownSessionId})`);
        }
        let webLines: string[] | undefined;
        let origin: ExamOrigin = hitView ? 'bank+model' : ragBlock ? 'model+rag' : 'model';
        const ws = settings.data.webSearch;
        const webApiKey = settings.getWebSearchApiKey();
        const webDec = decideShotWeb({
          bankHit: !!hitView,
          ragHit: !!ragBlock,
          webFallback: !!settings.data.exam?.webFallback,
          webConfigured: !!(ws?.enabled && webApiKey),
        });
        if (webDec.run) {
          send({ requestId: payload.requestId, kind: 'stage', stage: 'searching-web' });
          const w = await webSearch({
            provider: ws!.providerId ?? DEFAULT_SEARCH_PROVIDER,
            apiKey: webApiKey!,
            query: asked.slice(0, 120),
            maxResults: ws!.maxResults,
            timeoutMs: ws!.timeoutMs,
          });
          ms.web = w.ms;
          if (w.hits.length) {
            webLines = formatWebLines(w.hits);
            origin = 'model+web';
          }
        } else if (webDec.hint) {
          send({
            requestId: payload.requestId,
            kind: 'note',
            text: T().shotWebMiss,
          });
        }
        const persona = settings.data.exam?.persona ?? defaultPersona();
        const messages = buildExamAskMessages({
          subMode,
          question,
          instruction: payload.instruction,
          bankBlock,
          ragBlock,
          ragTier: shotRagTier,
          personaBlock: subMode === 'personality' ? buildPersonaBlock(persona, {}) : undefined,
          priorAnswer: payload.priorAnswer,
          webLines,
        });
        const tAnswer = Date.now();
        // Stream the model's tokens instead of swallowing them: the exam window
        // already renders `delta` (it was built for this), the phone needs it
        // even more, and `done` below stays authoritative — its text replaces
        // whatever was streamed, so a missed or duplicated delta cannot corrupt
        // the answer that gets persisted.
        const r = await chatStream(llmCfg, messages, { onDelta: (t) => send({ requestId: payload.requestId, kind: 'delta', text: t }) }, ac.signal);
        ms.model = Date.now() - tAnswer;
        ms.total = Date.now() - t0;
        const text = r.text.trim();
        if (!text && hitView) {
          send({ requestId: payload.requestId, kind: 'done', text: hitView.answer, origin: 'bank', ms });
          // same as the no-key bank exit: what the user can see must be checkable
          lastExam = { requestId: payload.requestId, question, subMode, answer: hitView.answer, at: Date.now() };
          return;
        }
        send({ requestId: payload.requestId, kind: 'done', text, origin, ms });
        lastExam = { requestId: payload.requestId, question, subMode, answer: text, at: Date.now() };
        ms.total = Date.now() - t0;
        if (shouldRunCheck({ subMode, question, answer: text, fromBank: false })) {
          // the first answer is already on screen; a failed check must not be
          // able to reach the outer catch and mark the whole ask as errored
          void runExamCheck(payload.requestId, 1).catch((e) =>
            console.warn('[exam] check round failed:', (e as Error).message),
          );
        }
        console.log(
          `[exam] ${subMode} ${origin} in ${ms.total}ms` +
            ` (read=${ms.read ?? 0} bank=${ms.bank ?? 0} model=${ms.model ?? 0})`,
        );
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        sendErr((e as Error).message);
      } finally {
        // the auto check round starts before this finally runs and takes over
        // this requestId's slot: deleting it here would make examCancel a no-op
        // while the check is still streaming. Only drop the answer's own abort.
        if (examControllers.get(payload.requestId) === ac) examControllers.delete(payload.requestId);
      }
    };
    ipcMain.on(IPC.examAsk, (_e, payload: ExamAskPayload) => void runExamAsk(payload));

    ipcMain.on(IPC.examCancel, (_e, requestId: string) => {
      examControllers.get(String(requestId))?.abort();
      examControllers.delete(String(requestId));
    });

    /**
     * one entry point, two callers: the exam window's button and the phone's op.
     * The return is a refusal code — undefined means a round really started. The
     * desktop button ignores it (its note/turn surfaces exist), but the phone op
     * forwards it to the bridge, so a rejected press is answered out loud instead
     * of being a button that does nothing with no explanation.
     */
    type ExamCheckRefusal = 'exam_check_no_context' | 'exam_check_busy' | 'exam_check_stale';
    const requestExamCheck = (hint?: string): ExamCheckRefusal | undefined => {
      const requestId = lastExam?.requestId;
      if (!requestId) {
        // no requestId of its own: the window and the phone both surface this
        // before their request filter, so it reads as a global caveat
        examSend({ requestId: '', kind: 'note', text: T().examCheckNoContext });
        return 'exam_check_no_context';
      }
      // a press while a DIFFERENT request is in flight is aimed at an answer
      // no renderer will show: the phone has no answer.streaming gate like the
      // desktop button, lastExam still points at the previous answer, and both
      // surfaces drop this requestId's events per the orphan rule — the user
      // would see 「已让模型重查一遍」 while an invisible round bills an LLM call.
      // examControllers holds every live answer round and check round, so one
      // scan covers both; a round of the reviewed answer itself is busy, not stale.
      for (const live of examControllers.keys()) {
        if (live === requestId) continue;
        console.log(`[exam] manual check ignored — request ${live} is in flight`);
        return 'exam_check_stale';
      }
      // one round at a time, and asked before the counter moves: pressing
      // 再检查一遍 while the auto round is still streaming must not spend a second
      // LLM call, and must not advance checkTurns to a number no round ever ran
      if (checkRunning.has(requestId)) {
        console.log(`[exam] manual check ignored — round ${checkTurns.get(requestId) ?? 1} for ${requestId} is still running`);
        return 'exam_check_busy';
      }
      // a manual round is user-requested: it runs ungated — even on a
      // bank-direct answer, which only the auto round skips. runExamCheck claims
      // the number once the round really starts; a refused press never advances it.
      const turn = (checkTurns.get(requestId) ?? 0) + 1;
      void runExamCheck(requestId, turn, hint?.trim().slice(0, 500));
      return undefined;
    };
    ipcMain.on(IPC.examCheck, (_e, p: { hint?: string }) => requestExamCheck(p?.hint));

    // ---- LAN companion (手机显示) ----
    screenShotAsk = async (): Promise<{ ok: boolean; ms: number; seq: number }> => {
      const t0 = Date.now();
      const cap = await companion.captureAndPush();
      if (!cap.ok) {
        // Desktop Duplication produces no frames while the session is locked or
        // an RDP client is disconnected — say so rather than silently nothing.
        console.warn('[shot] 截图为空（桌面可能已锁定或会话已断开）');
        const requestId = `c${Date.now().toString(36)}`;
        const mirror = (ev: ExamEvent): void => {
          examSend(ev);
          if (win && !win.isDestroyed()) win.webContents.send(IPC.examEvent, ev);
        };
        mirror({ requestId, kind: 'begin' });
        mirror({ requestId, kind: 'error', message: T().shotCaptureEmpty });
        return { ok: false, ms: Date.now() - t0, seq: 0 };
      }
      const c = settings.data.companion;
      // dual-screen on → the paired device is the display; nothing pops here
      if (shouldRaiseLocalExamWindow(c)) openExamWindow();
      void runExamAsk({
        requestId: `c${Date.now().toString(36)}`,
        subMode: settings.getPublic().exam.subMode,
        imageDataUrl: cap.imageDataUrl,
        // nothing was cropped, so the reader has to locate the question first
        wholeScreen: true,
        // no window owns this request — announce with begin, mirror to the main window
        shot: true,
      });
      console.log(`[shot] 整屏 seq=${cap.seq} 抓屏=${cap.ms}ms → 已送题库/模型`);
      return { ok: true, ms: cap.ms, seq: cap.seq };
    };

    /**
     * ⑦ The session a phone is looking at is the renderer's current one. Cached
     * from `IPC.sessionsSave` rather than re-read: `st` fires on every state
     * change, and the file is written by this same path.
     */
    function ctlCurrentSession(): StoredSession | null {
      const file = ctlSessions;
      if (!file?.currentId) return null;
      return file.sessions.find((s) => s.id === file.currentId) ?? null;
    }

    /**
     * Apply one command the bridge has already authorized, validated and
     * budgeted. Two style ladders and the exam pair are main's own business
     * (settings + the check pipeline); the rest belong to the renderer, which is
     * the only place that can start a capture, flip 连续回答, or ask a question
     * with the live transcript and material attached. A returned code is a
     * refusal the phone must be told about — undefined means the work ran.
     */
    function runCompanionControl(cmd: ControlCommand): string | undefined {
      // `server.ts` ran parseControlArg before this, so the value's shape is
      // already pinned by the op
      const value = cmd.value;
      if (cmd.op === 'richness' || cmd.op === 'expertise') {
        settings.applyPatch(
          cmd.op === 'richness'
            ? { llm: { answerRichness: value as AnswerRichness } }
            : { llm: { answerExpertise: value as AnswerExpertise } },
        );
        markPromptPrefixCold('companion');
        console.log(`[companion-ctl] ${cmd.op}=${String(value)} applied`);
        return;
      }
      // both exam ops are main-process concerns: 双屏做题时 the main window may
      // never be open, and they must work anyway — hence before that guard
      if (cmd.op === 'examSubMode') {
        settings.applyPatch({ exam: { subMode: value as ExamSubMode } });
        examSend({ requestId: '', kind: 'subMode', subMode: value as ExamSubMode });
        console.log(`[companion-ctl] exam sub-mode -> ${String(value)}`);
        return;
      }
      if (cmd.op === 'examCheck') {
        return requestExamCheck(typeof value === 'string' ? value : undefined);
      }
      if (!win || win.isDestroyed()) {
        console.log(`[companion-ctl] ${cmd.op} dropped: no main window`);
        return;
      }
      if (cmd.op === 'capture') win.webContents.send(IPC.companionCtlCapture, value as boolean);
      if (cmd.op === 'continuous') win.webContents.send(IPC.companionCtlContinuous, value as boolean);
      if (cmd.op === 'ask') win.webContents.send(IPC.companionCtlAsk, value as string);
      console.log(`[companion-ctl] ${cmd.op}=${String(value)} sent to renderer`);
    }

    companion.attachControl({
      state: () => {
        const s = ctlCurrentSession();
        return {
          capturing,
          continuous: ctlContinuous,
          richness: settings.data.llm.answerRichness ?? DEFAULT_RICHNESS,
          expertise: settings.data.llm.answerExpertise ?? DEFAULT_EXPERTISE,
          // canonical default, same as getPublic: a legacy file without the key
          // must still echo a settled value or the phone's segment never lands
          examSubMode: settings.data.exam?.subMode ?? 'aptitude',
          session: s ? { id: s.id, name: s.name, answers: s.turns.length } : null,
        };
      },
      turns: (): StoredTurn[] => ctlCurrentSession()?.turns ?? [],
      run: runCompanionControl,
    });

    ipcMain.handle(IPC.companionState, () => companion.state());
    ipcMain.handle(IPC.companionApply, async (): Promise<CompanionState> => {
      await companion.apply();
      return companion.state();
    });
    ipcMain.handle(IPC.companionPair, async (): Promise<CompanionState> => {
      companion.startPairing();
      return companion.state();
    });
    ipcMain.handle(IPC.companionRevoke, async (_e, name: string): Promise<CompanionState> => {
      companion.revoke(String(name ?? ''));
      return companion.state();
    });
    ipcMain.handle(IPC.companionQr, () => companion.qrSvg());
    ipcMain.handle(IPC.companionShot, () => screenShotAsk?.() ?? Promise.resolve({ ok: false, ms: 0, seq: 0 }));
    /**
     * Narrow write channel for the connect window: it may only touch the
     * companion section. Handing it settings:set would let that window rewrite
     * API keys and restart the ASR engine.
     */
    ipcMain.handle(IPC.companionPatch, async (_e, patch: SettingsPatch['companion']) => {
      const was = !!settings.data.companion?.enabled;
      if (patch && typeof patch === 'object') settings.applyPatch({ companion: patch });
      await companion.apply();
      if (patch?.enabled !== undefined) syncConnectWindow(was, !!patch.enabled);
      return companion.state();
    });
    /**
     * Entering 双屏 raises the QR window; leaving it takes the window down with
     * the mode. Declared as a hoisted function because the settings handler
     * above is registered earlier in this scope than this block.
     */
    function syncConnectWindow(was: boolean, next: boolean): void {
      if (was === next) return;
      if (next) {
        const { win: w } = showConnectWindow(connectWin);
        connectWin = w;
      } else if (connectWin && !connectWin.isDestroyed()) {
        connectWin.hide();
      }
    }

    ipcMain.handle(IPC.connectOpen, async () => {
      const { win: w } = showConnectWindow(connectWin);
      connectWin = w;
      return companion.state();
    });
    ipcMain.on(IPC.connectClose, () => {
      if (connectWin && !connectWin.isDestroyed()) connectWin.hide();
    });
    // Bind the port only once the main app exists: before that there is nothing
    // worth showing, and a bridge listening during the wizard would hold a port
    // the user has not agreed to yet.
    void companion.apply();

    ipcMain.handle(IPC.examOpen, () => {
      openExamWindow();
      return true;
    });
    ipcMain.on(IPC.examClose, () => {
      if (examWin && !examWin.isDestroyed()) examWin.hide();
    });
    ipcMain.handle(IPC.examSetMode, (_e, subMode: ExamSubMode) => {
      if (!['aptitude', 'technical', 'personality', 'open'].includes(String(subMode))) return false;
      settings.applyPatch({ exam: { subMode } });
      // broadcast after the write (spec §4.3): a phone-side change and a
      // still-open desktop window must converge on the same sub-mode, and runExamAsk
      // now reads settings — the event keeps the open picker honest too
      examSend({ requestId: '', kind: 'subMode', subMode });
      // and the phone's segment: it colours itself from `st` only, so without
      // this a desktop-side change leaves the phone showing the old mode
      companion.publishState();
      return true;
    });
    ipcMain.handle(IPC.examStatus, () => examStatusView());
    ipcMain.handle(IPC.examBind, async (_e, p: { subMode: ExamSubMode }) => {
      const mode = (p?.subMode ?? 'aptitude') as ExamSubMode;
      const r = await dialog.showOpenDialog({ title: T().examBindTitle, properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      settings.applyPatch({ exam: { banks: { [mode]: r.filePaths[0] } as Partial<Record<ExamSubMode, string>> } });
      void examBanks.bind(mode, r.filePaths[0], (prog) => {
        if (examWin && !examWin.isDestroyed()) examWin.webContents.send(IPC.examProgress, prog);
      });
      return { dir: r.filePaths[0] };
    });
    ipcMain.handle(IPC.examRescan, async (_e, p: { subMode?: ExamSubMode }) => {
      const binds = (settings.data.exam?.banks ?? {}) as Partial<Record<ExamSubMode, string>>;
      if (p?.subMode) await examBanks.bind(p.subMode, binds[p.subMode]);
      else await examBanks.bindAll(binds);
      return examStatusView();
    });
    ipcMain.handle(IPC.examBankSearch, (_e, p: { subMode: ExamSubMode; question: string }) => {
      const mode = (p?.subMode ?? 'aptitude') as ExamSubMode;
      const v = examBanks.search(mode, String(p?.question ?? ''));
      const all = [v.best, ...v.others].filter(Boolean);
      return all.map((h) => ({ ...bankView(h!.entry, mode, h!.score), confidence: h!.confidence }));
    });
    ipcMain.handle(IPC.examPersonaSet, (_e, p: { persona: unknown }) => {
      const persona = p?.persona === null ? null : parsePersona(p?.persona);
      settings.applyPatch({ exam: { persona: persona === null ? (null as never) : persona ?? undefined } });
      return settings.getPublic();
    });
    ipcMain.handle(IPC.examPersonaResearch, async (_e, p: { role?: string; company?: string }) => {
      const role = String(p?.role ?? '').trim();
      const ws = settings.data.webSearch;
      const apiKey = settings.getWebSearchApiKey();
      const llmKey = settings.getLlmApiKey() ?? '';
      const llmCfg: LlmConfig = {
        baseUrl: settings.data.llm.baseUrl,
        model: settings.data.llm.model,
        apiKey: llmKey,
      };
      if (!llmKey && settings.data.llm.providerId !== 'ollama') {
        console.warn('[exam-persona] no LLM key');
        return null;
      }
      let webLines: string[] = [];
      if (ws?.enabled && apiKey) {
        const q = [role, p?.company, '性格测评 考察 特质 要求'].filter(Boolean).join(' ');
        const w = await webSearch({
          provider: ws.providerId ?? DEFAULT_SEARCH_PROVIDER,
          apiKey,
          query: q,
          maxResults: ws.maxResults,
        });
        webLines = formatWebLines(w.hits);
      }
      try {
        const r = await chatOnce(
          llmCfg,
          buildPersonaResearchMessages(role, p?.company, webLines),
          { maxTokens: 700, temperature: 0.2, thinking: toolNoThinking() },
        );
        const json = r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1);
        const persona = parsePersona(JSON.parse(json));
        if (!persona) return null;
        settings.applyPatch({ exam: { persona: { ...persona, role: role || persona.role } } });
        console.log(`[exam-persona] ${persona.targets.length} dims for ${role || '(none)'}`);
        return { ...persona, role: role || persona.role };
      } catch (e) {
        console.warn('[exam-persona] research failed:', (e as Error).message);
        return null;
      }
    });

    // ---- question gate (面试模式持续答) ----
    // Free heuristics decide the obvious cases; only a genuinely ambiguous line
    // costs one tiny classification call, and a slow provider can never block an
    // answer: the fallback is to answer, which is the pre-existing behaviour.
    /**
     * P2: the async transcript corrector. One small, temperature-0, silent-fail
     * chatOnce: it never throws to the caller and never blocks anything — the
     * answer path and the segment publication both run without waiting for it.
     */
    const LLM_CORRECT_TIMEOUT_MS = 4000;
    const llmCorrectLine = async (text: string, recent: string[] = []): Promise<string | null> => {
      const line = text.trim();
      if (!line) return null;
      const apiKey = settings.getLlmApiKey();
      if (!apiKey && settings.data.llm.providerId !== 'ollama') return null;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), LLM_CORRECT_TIMEOUT_MS);
      try {
        const r = await chatOnce(
          {
            baseUrl: settings.data.llm.baseUrl,
            model: settings.data.llm.model,
            apiKey: apiKey ?? '',
          },
          buildCorrectMessages(line, recent),
          {
            maxTokens: Math.min(400, Math.max(64, line.length * 2)),
            temperature: 0,
            thinking: toolNoThinking(),
            signal: ac.signal,
          },
        );
        const out = r.text.trim();
        // an explanation or an expansion pasted back is not a correction
        if (!out || out.length > Math.max(200, line.length * 4)) return null;
        return out;
      } catch (e) {
        if (VERBOSE_LOGS) console.warn(`[asr-correct] llm failed: ${(e as Error).message}`);
        return null;
      } finally {
        clearTimeout(timer);
      }
    };
    ipcMain.handle(IPC.llmCorrect, async (_e, p: { text?: string; recent?: string[] }) => {
      const text = String(p?.text ?? '');
      return (await llmCorrectLine(text, Array.isArray(p?.recent) ? p!.recent! : [])) ?? text;
    });

    ipcMain.handle(IPC.llmGate, async (_e, p: { requestId: string; line: string; recent?: string[] }) => {
      const line = String(p?.line ?? '').trim();
      const t0 = Date.now();
      const requestId = String(p?.requestId ?? '');
      const h = heuristic(line);
      if (h.verdict) {
        gateMemory.set(line.slice(0, 120), h.verdict);
        return { requestId, verdict: h.verdict, via: 'heuristic', ms: Date.now() - t0 } as LlmGateResult;
      }
      // Ambiguous lines: consult the model-verdict cache BEFORE paying for a
      // classifier round-trip (previously gateMemory.get lived only inside the
      // heuristic branch, so model results were written but never read).
      const cached = gateMemory.get(line.slice(0, 120));
      if (cached && cached !== 'pending') {
        return { requestId, verdict: cached, via: 'model', ms: Date.now() - t0 } as LlmGateResult;
      }
      const apiKey = settings.getLlmApiKey();
      if (!apiKey && settings.data.llm.providerId !== 'ollama')
        return { requestId, verdict: 'answer', via: 'heuristic', ms: 0 } as LlmGateResult;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), GATE_TIMEOUT_MS);
      try {
        const r = await chatOnce(
          {
            baseUrl: settings.data.llm.baseUrl,
            model: settings.data.llm.model,
            apiKey: apiKey ?? '',
          },
          gateMessages(line, (p?.recent ?? []).slice(-6)),
          { maxTokens: 6, temperature: 0, signal: ac.signal, thinking: toolNoThinking() },
        );
        const verdict = parseVerdict(r.text) ?? 'answer';
        gateMemory.set(line.slice(0, 120), verdict);
        const out: LlmGateResult = { requestId, verdict, via: 'model', ms: Date.now() - t0 };
        if (out.ms > GATE_TIMEOUT_MS) console.warn(`[gate] slow classifier ${out.ms}ms`);
        return out;
      } catch (e) {
        // The fallback is deliberate — a classifier that cannot be reached must
        // not swallow the user's question — but it used to be invisible, so a
        // misconfigured key looked like "the assistant answers everything".
        console.warn(
          `[gate] 分类请求失败：${(e as Error)?.message ?? String(e)}；按「需要回答」处理`,
        );
        return { requestId, verdict: 'answer', via: 'heuristic', ms: Date.now() - t0 } as LlmGateResult;
      } finally {
        clearTimeout(timer);
      }
    });

    // ---- speculative retrieval (pipeline-latency ②) ----
    // The renderer only reports partials while continuous mode is ON, so this
    // side never needs to know about the mode. SPECULATIVE_RETRIEVAL is the
    // one-line kill switch: the whole benefit rests on "the final sentence
    // equals a spoken partial", which is engine behaviour — the hit counter
    // below is what decides whether this stays on.
    const SPECULATIVE_RETRIEVAL = true;
    const SPEC_DEBOUNCE_MS = 300;
    /** hard cap on retrieval delay before the answer starts streaming */
    const RETRIEVE_HARD_BUDGET_MS = 350;
    const specCache = new SpeculativeCache<RetrieveResult | null>();
    let specTimer: NodeJS.Timeout | undefined;
    let specHits = 0;
    let specMisses = 0;
    ipcMain.on(
      IPC.llmSpeculate,
      (_e, p: { text?: string; sessionId?: string; history?: { role: 'user' | 'assistant'; content: string }[] }) => {
        if (!SPECULATIVE_RETRIEVAL) return;
        const text = String(p?.text ?? '').trim();
        if (!text) return;
        if (p?.sessionId) lastKnownSessionId = String(p.sessionId);
        if (specTimer) clearTimeout(specTimer);
        const history = Array.isArray(p?.history) ? p!.history! : undefined;
        const sessionId = p?.sessionId;
        specTimer = setTimeout(() => {
          // speculation never spawns the worker or waits for a download
          if (rag.status().state !== 'ready') return;
          if (text.length < MIN_QUERY_CHARS) return;
          // Identical retrieval query + key as runAsk so a prefetched follow-up
          // actually hits the formal question's cache entry.
          const rQuery = retrievalQuery(text, history);
          specCache.set(
            specKey(sessionId, rQuery),
            rag.retrieve(rQuery, sessionId).catch(() => null),
          );
        }, SPEC_DEBOUNCE_MS);
      },
    );

    // ---- upgrade P1.5: main-process loopback capture (Windows WASAPI / Linux PipeWire) ----
    ipcMain.on(IPC.nativeCaptureStart, (_e, deviceId?: string) => {
      if (!systemLoopback.available) {
        _e.sender.send(
          IPC.nativeCaptureError,
          systemLoopbackKind === 'none' && process.platform === 'linux'
            ? 'pw-record 不可用（安装 pipewire-utils）或 PipeWire 未运行'
            : 'native loopback is unavailable on this platform',
        );
        return;
      }
      captureWatcher = _e.sender;
      systemLoopback
        .start(deviceId)
        .then(() => console.log(`[system-loopback] started (${systemLoopbackKind})`))
        .catch((e: Error) => {
          console.warn('[system-loopback] start failed:', e.message);
          captureWatcher = null;
          _e.sender.send(IPC.nativeCaptureError, e.message);
        });
    });
    ipcMain.on(IPC.nativeCaptureStop, () => {
      systemLoopback.stop();
    });
    ipcMain.handle(IPC.loopbackSinks, async (): Promise<LoopbackSinksView> => {
      if (process.platform !== 'linux') return { sinks: [], defaultSink: null };
      try {
        const { sinks, defaultSink } = await listLinuxLoopbackSinks();
        return {
          sinks,
          defaultSink: pickLoopbackSink(sinks, undefined, defaultSink?.id ?? null),
        };
      } catch {
        return { sinks: [], defaultSink: null };
      }
    });

    // ---- region screenshot: capture full screen, let the user drag a region
    // on a STEALTH overlay that shows the capture as its (opaque) background —
    // avoids the transparent-window black-screen bug and is excluded from
    // recording via content protection. Returns the cropped image dataURL. ----
    let regionResolve: ((r: { x: number; y: number; width: number; height: number } | null) => void) | null = null;
    let pendingRegionImage: string | null = null;
    let regionWin: BrowserWindow | null = null;

    ipcMain.handle(IPC.regionImage, () => pendingRegionImage);
    ipcMain.on(IPC.regionRect, (_e, r) => {
      const f = regionResolve;
      regionResolve = null;
      regionWin?.close();
      f?.(r);
    });
    ipcMain.on(IPC.regionCancel, () => {
      const f = regionResolve;
      regionResolve = null;
      regionWin?.close();
      f?.(null);
    });

    ipcMain.handle(IPC.regionPick, async () => {
      const disp = screen.getPrimaryDisplay();
      const sf = disp.scaleFactor;
      const w = Math.round(disp.size.width * sf);
      const h = Math.round(disp.size.height * sf);
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } });
      const src = sources.find((s) => s.display_id === String(disp.id)) ?? sources[0];
      if (!src) return null;
      const full = src.thumbnail;
      pendingRegionImage = full.toDataURL();

      const rect = await new Promise<{ x: number; y: number; width: number; height: number } | null>((resolve) => {
        regionResolve = resolve;
        const b = disp.bounds;
        const ov = new BrowserWindow({
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          frame: false,
          alwaysOnTop: true,
          skipTaskbar: true,
          hasShadow: false,
          resizable: false,
          movable: false,
          fullscreenable: false,
          enableLargerThanScreen: true,
          webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true },
        });
        regionWin = ov;
        ov.setContentProtection(true); // selection overlay invisible to recording
        ov.setAlwaysOnTop(true, 'screen-saver');
        ov.on('closed', () => {
          if (regionResolve) {
            const f = regionResolve;
            regionResolve = null;
            f(null);
          }
          regionWin = null;
        });
        void ov.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(regionOverlayHtml(T().regionTip)));
      });

      const img = pendingRegionImage;
      pendingRegionImage = null;
      if (!rect || rect.width < 4 || rect.height < 4 || !img) return null;
      try {
        const cropped = full.crop({
          x: Math.round(rect.x * sf),
          y: Math.round(rect.y * sf),
          width: Math.round(rect.width * sf),
          height: Math.round(rect.height * sf),
        });
        return cropped.toDataURL();
      } catch (e) {
        console.error('[region] crop failed:', (e as Error).message);
        return null;
      }
    });
    ipcMain.handle(IPC.stealthSet, (_e, on: boolean) => {
      settings.applyPatch({ ui: { stealth: on } });
      interactOverride = false;
      applyStealth();
      return on;
    });
    ipcMain.handle(IPC.stealthStateGet, () => overlayProtection());
    ipcMain.handle(IPC.passThroughSet, (_e, passThroughOn: boolean) => {
      // Entering interact mode also focuses the window so click-away emits blur.
      setInteractOverride(!passThroughOn, !passThroughOn);
      return overlayProtection().passThrough;
    });
    // ---- v1.0.4 in-app install ----
    ipcMain.handle(IPC.updaterGet, () => updaterView());
    /**
     * The only two actions the overlay may ask for. 'install' is what the
     * confirmation panel's button means — nothing else can reach
     * quitAndInstall(), and the gate + canInstall() are re-checked here rather
     * than trusted from the menu that produced the click.
     */
    ipcMain.handle(IPC.updaterAct, (_e, action: UpdaterAction) => {
      // only the overlay may ask: the region-picker window is created with this
      // same preload, and a window that exists for 300 ms to drag a rectangle
      // over the screen has no business starting a download
      if (_e.sender !== win?.webContents) {
        console.warn('[updater] install action from an unexpected window; ignored');
        return updaterView();
      }
      const view = updaterView();
      if (!view.allowed || !updater) return view;
      if (action === 'check') void updater.check();
      if (action === 'download') void updater.download();
      if (action === 'cancel') updater.cancel();
      if (action === 'install') {
        if (updater.confirmInstall()) console.log('[updater] handing over to the installer');
        else console.warn('[updater] install refused by the state machine');
      }
      return updaterView();
    });
    ipcMain.on(IPC.winHide, () => win?.hide());
    ipcMain.on(IPC.appQuit, () => app.quit());

    // ---- LLM (R4): streaming answers; key stays in the main process ----
    // upgrade P1: per-kind routing + failover; the book remembers providers
    // that just failed so the next request reorders them to the back.
    const llmControllers = new Map<string, AbortController>();
    /** bumped on session delete so late memo LLM results never re-pollute a dead session */
    const sessionMemoEpoch = new Map<string, number>();
    const llmFailures = new FailureBook();

    const resolvePrimaryEndpoint = (): Endpoint => ({
      baseUrl: settings.data.llm.baseUrl,
      model: settings.data.llm.model,
      apiKey: settings.getLlmApiKey() ?? '',
      label: 'primary',
      thinking: findPresetByEndpoint(settings.data.llm.baseUrl, settings.data.llm.model, 'text-llm')
        ?.thinking,
      thinkingLevel: settings.data.llm.thinking,
    });

    ipcMain.on(IPC.llmAsk, (_e, payload: LlmAskPayload) => {
      // a throw before the `work` chain is built must not become an unhandled
      // rejection: the renderer would wait for a done event that never comes
      void runAsk(payload).catch((e: Error) => {
        console.error('[llm] ask handler failed:', e.message);
        llmControllers.delete(payload.requestId);
        publishLlm({ requestId: payload.requestId, kind: 'error', message: e.message });
      });
    });
    const runAsk = async (payload: LlmAskPayload): Promise<void> => {
      if (payload.sessionId) lastKnownSessionId = payload.sessionId;
      const ac = new AbortController();
      // After cancellation every late event is dropped — the renderer already
      // marked the turn `cancelled` locally and never revives it.
      const sendEv = (ev: LlmEvent): void => {
        if (ac.signal.aborted) return;
        publishLlm(ev);
      };
      const primary = resolvePrimaryEndpoint();
      // keyless primary is only valid for providers that need no key (Ollama)
      if (!primary.apiKey && settings.data.llm.providerId !== 'ollama') {
        sendEv({ requestId: payload.requestId, kind: 'error', message: T().noApiKey });
        return;
      }
      // pipeline-latency ④: the whole ask is timed against this; ttft is the
      // number the user actually feels (question received → first token out)
      const askT0 = Date.now();
      // A second ask while one is still streaming is either a deliberate
      // follow-up or a double submit. It used to be invisible, which is how a
      // duplicated question went unnoticed on 2026-12-23; log it so the next
      // occurrence says which it was.
      if (llmControllers.size > 0) {
        console.warn(
          `[llm] new request while ${llmControllers.size} still in flight (mode=${payload.mode}, session=${payload.sessionId ?? '-'})`,
        );
      }
      llmControllers.set(payload.requestId, ac);
      const isTranslate = payload.mode === 'translate';
      /** hard output backstop for this answer; also how truncation is detected */
      const answerMaxTokens = isTranslate
        ? undefined
        : RICHNESS_MAX_TOKENS[settings.data.llm.answerRichness ?? DEFAULT_RICHNESS];
      // session dual-slot material first; the global default KB only fills in
      // when the session has nothing (translate stays a clean pass-through)
      const hasMaterial = !!(payload.resume || payload.jd || payload.background);

      // "answer with multimodal": route through the vision provider (proxy-aware,
      // non-streaming). Otherwise stream from the text LLM (direct, fastest).
      // Resolved once and reused below, so the guard and the request can never
      // disagree about which vision endpoint was in effect.
      const visionCfg =
        settings.data.llm.answerWithVision && payload.mode !== 'translate'
          ? settings.getVisionConfig()
          : undefined;
      const useVision = !!visionCfg;

      // upgrade P3: /trigger skills steer free-ask behaviour — resolved before
      // retrieval so the knowledge base sees the real question, not the trigger
      let skillInstruction: string | undefined;
      let freeQuestion = payload.freeQuestion;
      if (payload.mode === 'free' && freeQuestion) {
        const skill = skills.match(freeQuestion);
        if (skill) {
          skillInstruction = skill.instruction;
          freeQuestion = skills.stripTrigger(freeQuestion, skill) ?? '';
          console.log(`[skills] matched ${skill.trigger} (${skill.name})`);
        }
      }

      // ---- knowledge-first answer routing ----
      // 1. prepared Q&A direct hit  → the answer is shown verbatim at once and
      //    the model only enriches it (no network, tens of ms)
      // 2. semantic recall hits     → normal RAG context
      // 3. nothing relevant         → BYOK web search (when configured), then
      //    the model answers from the retrieved pages
      // Served ONLY by an already-ready worker: a question must never block on
      // a model download. Free-ask goes through the same routing — that is
      // where a typed prepared question is most likely to hit.
      let ragContext: string[] | undefined;
      /** KB-1: budget + wording for `ragContext`, decided by retrieval confidence */
      let ragTier: TierPlan | undefined;
      /** recalled blocks with unsettled figures — forces both out loud, never a pick */
      let ragConflicts: string[] = [];
      let factsHint: string | undefined;
      let qaHit: { question: string; answer: string } | undefined;
      /** ③ 先答后补: started unawaited during routing, consumed after done */
      let webPromise: Promise<WebSearchOutcome> | undefined;
      let webQuestion = '';
      let retrieveMs: number | undefined;
      let ttftMs: number | undefined;
      if (!isTranslate) {
        const q =
          payload.mode === 'free'
            ? freeQuestion ?? ''
            : payload.question || payload.recentTranscript?.at(-1) || '';
        // Speculative and formal retrieval share ONE retrieval query and ONE
        // cache key (both use retrievalQuery + normalized specKey), and reuse
        // the in-flight promise instead of launching a duplicate embedding job.
        // The formal question never waits longer than RETRIEVE_HARD_BUDGET_MS:
        // past that it answers immediately from the model-free lexical channels.
        const retrieveStart = Date.now();
        const rQuery = retrievalQuery(q, payload.history);
        const rKey = specKey(payload.sessionId, rQuery);
        const specP = SPECULATIVE_RETRIEVAL ? specCache.get(rKey) : undefined;
        const liveP = (specP ?? rag.retrieve(rQuery, payload.sessionId)).catch(() => null);
        type RaceOutcome =
          | { kind: 'ok'; value: RetrieveResult | null }
          | { kind: 'timeout' }
          | { kind: 'aborted' };
        let budgetTimer: NodeJS.Timeout | undefined;
        const signal = ac.signal;
        let onAbortBudget: (() => void) | undefined;
        const raceResult = await Promise.race([
          liveP.then((value): RaceOutcome => ({ kind: 'ok', value })),
          new Promise<RaceOutcome>((res) => {
            budgetTimer = setTimeout(() => res({ kind: 'timeout' }), RETRIEVE_HARD_BUDGET_MS);
          }),
          new Promise<RaceOutcome>((res) => {
            if (signal.aborted) {
              res({ kind: 'aborted' });
              return;
            }
            onAbortBudget = () => res({ kind: 'aborted' });
            signal.addEventListener('abort', onAbortBudget, { once: true });
          }),
        ]);
        if (budgetTimer) clearTimeout(budgetTimer);
        if (onAbortBudget) signal.removeEventListener('abort', onAbortBudget);
        if (ac.signal.aborted || raceResult.kind === 'aborted') return;

        let r: RetrieveResult;
        if (raceResult.kind === 'ok' && raceResult.value) {
          r = raceResult.value;
          if (specP) {
            specHits++;
            console.log(
              `[spec] hit ${specHits}/${specHits + specMisses}` + (VERBOSE_LOGS ? `: "${q.slice(0, 40)}"` : ''),
            );
          }
        } else {
          if (specP) specMisses++;
          // keep the late in-flight result cached for a possible repeat ask
          if (!specP) specCache.set(rKey, liveP);
          r = await rag.retrieveLexical(rQuery, payload.sessionId);
          if (ac.signal.aborted) return;
          if (raceResult.kind === 'timeout') {
            console.log(`[rag] retrieve exceeded ${RETRIEVE_HARD_BUDGET_MS}ms budget, using lexical fallback`);
          }
        }
        retrieveMs = Date.now() - retrieveStart;
        // read before the branch chain below: a settled-figure warning must not
        // be lost just because the answer came from a Q&A pair
        ragConflicts = r.conflicts;
        // upgrade P3: recalled claimed facts keep long sessions self-consistent
        if (r.facts.length) factsHint = formatFactsHint(r.facts.map((f) => f.text));
        const top = r.qa[0];
        if (top) {
          qaHit = { question: top.question, answer: top.answer };
          console.log(
            `[rag] prepared answer hit (${top.exact ? 'literal' : 'semantic'} ${top.score}) in ${r.ms}ms`,
          );
        }
        // A prepared answer never REPLACES the document recall: a pair can be
        // nearby on the topic while answering a different question (measured:
        // a thread-pool question pulled a process-thread-limit pair at 0.61).
        // The docs are what lets the model correct such a pair.
        // KB-1: the tier also decides whether the material reaches the prompt at
        // all. `none` returns no hits (so the web fallback below is reachable
        // only then), and a disabled tierer reports `strong` with every hit —
        // i.e. exactly the pre-KB-1 flow.
        ragTier = r.tier;
        if (r.hits.length) {
          ragContext = r.hits.map((h: RagHitView) =>
            h.source === '知识库' || isQuestionBankRef(h.ref)
              ? `[参考题集|${h.ref ?? h.source}] ${h.text}`
              : `[资料|${h.ref ?? h.source}] ${h.text}`,
          );
        } else if (!top && q.length >= MIN_QUERY_CHARS) {
          // a real question the knowledge base has nothing on — the web.
          // ③ 先答后补: NEVER awaited here; the answer starts on the model's
          // own knowledge and whatever the search returns is appended after
          // the stream completes. Too-short utterances still never leave.
          const ws = settings.data.webSearch;
          const apiKey = settings.getWebSearchApiKey();
          if (ws?.enabled && apiKey && !isTranslate) {
            webPromise = webSearch({
              provider: ws.providerId ?? DEFAULT_SEARCH_PROVIDER,
              apiKey,
              query: q,
              maxResults: ws.maxResults,
              timeoutMs: ws.timeoutMs,
            });
            webQuestion = q;
            sendEv({ requestId: payload.requestId, kind: 'web-pending' });
          }
        }
        if (ragContext || factsHint || qaHit || webPromise) {
          console.log(`[rag] retrieve ${r.ms}ms: qa=${r.qa.length} hits=${r.hits.length}`);
        }
      }

      const messages = buildAnswerMessages({
        mode: payload.mode,
        question: payload.question,
        freeQuestion,
        recentTranscript: payload.recentTranscript,
        recentSpeakers: payload.recentSpeakers,
        answerLang: payload.answerLang ?? settings.data.llm.answerLang,
        richness: settings.data.llm.answerRichness,
        expertise: settings.data.llm.answerExpertise,
        history: payload.history,
        resume: isTranslate ? undefined : payload.resume,
        jd: isTranslate ? undefined : payload.jd,
        memo: isTranslate ? undefined : payload.memo,
        notes: isTranslate ? undefined : rag.notes.text,
        promptLayers: isTranslate ? undefined : promptLayers(),
        ragContext: isTranslate ? undefined : ragContext,
        ragConflicts: isTranslate ? undefined : ragConflicts,
        ragTier: isTranslate ? undefined : ragTier,
        qaHit: isTranslate ? undefined : qaHit,
        consistencyHint: isTranslate ? undefined : factsHint,
        skillInstruction,
        background: isTranslate ? undefined : payload.background || (hasMaterial ? undefined : knowledge.text),
      });

      const primaryCtx = {
        endpoint: primary,
        providerId: settings.data.llm.providerId,
      };
      // The vision transport is non-streaming (one round-trip, whole completion
      // at once). It is only worth that wait when the prompt actually carries
      // an image — a text-only interview answer must stream from the text
      // endpoint, or the user stares at nothing until the last token lands.
      const visionTransport = useVision && hasImageContent(messages);
      const resolve = (presetId: string) =>
        resolveEndpointForPreset(presetId, {
          primary: primaryCtx,
          routeKeys: settings.getRouteKeys(),
          thinkingByPreset: settings.data.llm.thinkingByPreset,
        });
      const kind = classifyQuestion(payload.question || payload.recentTranscript?.at(-1) || '');
      const plan = llmFailures.reorder(
        planBackends({ mode: payload.mode, kind, routing: settings.data.llm.routing, primary: primaryCtx, resolve }),
      );

      // a real answer request refreshes the provider-side prefix cache itself —
      // but only when the primary endpoint is the one actually serving, since
      // the cache is per provider/model pair
      if (!isTranslate && !visionTransport && payload.mode !== 'free' && plan[0] === primary) {
        // Keep the remembered material in step with `lastPrefix`: a later
        // markPromptPrefixCold re-warms lastPrewarmMaterial and must produce the
        // SAME bytes this answer just cached, not the last ▶-prewarm's material.
        const material = { resume: payload.resume || payload.background, jd: payload.jd };
        lastPrewarmMaterial = material;
        lastPrefix = stablePrefixFor(material.resume, material.jd);
        lastPrefixActivity = Date.now();
      }

      // ③ the supplement call: small, non-streaming (so the NO_SUPPLEMENT
      // sentinel can be filtered out before it ever reaches the screen), and
      // it always closes the web-pending hint with web-done — success,
      // silence, failure or cancel alike. The main answer stands on its own:
      // a failed supplement stays silent.
      const runSupplement = async (
        p: Promise<WebSearchOutcome>,
        mainText: string,
        servingEndpoint?: Endpoint,
      ): Promise<void> => {
        try {
          const w = await p;
          if (ac.signal.aborted) return;
          if (!w.hits.length) {
            console.warn(`[websearch] no hits (${w.error ?? 'empty'}) ${w.ms}ms`);
            return;
          }
          // Supplement must go to the endpoint that actually served the main
          // answer (routed/fallback preset + its key), not always primary.
          const ep = servingEndpoint ?? primary;
          console.log(`[websearch] supplement: ${w.hits.length} hits ${w.ms}ms`);
          sendEv({ requestId: payload.requestId, kind: 'web', sources: webSources(w.hits) });
          const s = await chatOnce(
            {
              baseUrl: ep.baseUrl,
              model: ep.model,
              apiKey: ep.apiKey ?? '',
            },
            supplementMessages(webQuestion, mainText, formatWebLines(w.hits)),
            { maxTokens: 400, temperature: 0.3, signal: ac.signal, thinking: toolNoThinking() },
          );
          if (ac.signal.aborted) return;
          const text = s.text.trim();
          if (text && !isNoSupplement(text)) {
            sendEv({ requestId: payload.requestId, kind: 'web-sup', text });
          }
        } catch (e) {
          if (!ac.signal.aborted) {
            console.warn('[websearch] supplement failed:', (e as Error).message);
          }
        } finally {
          sendEv({ requestId: payload.requestId, kind: 'web-done' });
        }
      };

      const work: Promise<{
        text: string;
        usage?: ChatResult['usage'];
        endpoint?: Endpoint;
        finishReason?: string;
        partial?: boolean;
        warning?: string;
      }> = visionTransport
        ? visionChat(
            {
              baseUrl: visionCfg!.baseUrl,
              model: visionCfg!.model,
              apiKey: visionCfg!.apiKey,
              proxyUrl: visionCfg!.proxyUrl,
            },
            messages,
            ac.signal,
          ).then((text) => {
            sendEv({ requestId: payload.requestId, kind: 'delta', text });
            return { text };
          })
        : (async () => {
            const streamArgs = {
              endpoints: plan,
              messages,
              // hard backstop so the standard rung cannot drift into an essay;
              // translate stays an uncapped pass-through
              maxTokens: answerMaxTokens,
              temperature: isTranslate ? undefined : (settings.data.llm.answerTemperature ?? DEFAULT_ANSWER_TEMPERATURE),
              onDelta: (text: string) => {
                if (ac.signal.aborted) return;
                if (ttftMs === undefined) ttftMs = Date.now() - askT0;
                sendEv({ requestId: payload.requestId, kind: 'delta', text });
              },
              onReasoning: (text: string) => {
                if (!ac.signal.aborted) sendEv({ requestId: payload.requestId, kind: 'reasoning', text });
              },
              signal: ac.signal,
              // a black-holed routed endpoint must not hang a live answer; with
              // only one endpoint adapter.ts applies its own 12s default (null on loopback)
              firstTokenTimeoutMs: plan.length > 1 ? 8000 : undefined,
              onAttemptError: (ep: Endpoint, err: Error, hadDelta: boolean) => {
                console.warn(
                  `[llm] endpoint failed (${ep.label}, deltas=${hadDelta}): ${err.message}`,
                );
                llmFailures.markFailure(ep, err);
                if (!hadDelta && plan.length > 1) {
                  const next = plan[plan.indexOf(ep) + 1];
                  if (next) console.log(`[llm] falling back to ${next.label}`);
                }
              },
            };
            try {
              return await streamWithFallback(streamArgs);
            } catch (e) {
              // Retry ONCE only for a genuine empty completion. Never blind-retry
              // MAX_TOKENS_EXHAUSTED (thinking ate the budget) or partial streams.
              if (
                e instanceof LlmStreamError &&
                e.code === 'EMPTY_RESPONSE' &&
                !ac.signal.aborted
              ) {
                console.warn('[llm] empty completion (EMPTY_RESPONSE), retrying once');
                return await streamWithFallback(streamArgs);
              }
              throw e;
            }
          })();

      work
        .then((r) => {
          if (ac.signal.aborted) return;
          if (r.endpoint) llmFailures.markSuccess(r.endpoint);
          const u = r.usage;
          if (u) {
            // prewarm acceptance signal: after a warm, hit ≈ prefix length
            const reasoningTokens = u.completion_tokens_details?.reasoning_tokens ?? 0;
            console.log(
              `[llm] done mode=${payload.mode} cache_hit=${u.prompt_cache_hit_tokens ?? '?'} cache_miss=${u.prompt_cache_miss_tokens ?? '?'} completion=${u.completion_tokens ?? '?'} reasoning_tokens=${reasoningTokens}`,
            );
            if (r.partial || (answerMaxTokens && typeof u.completion_tokens === 'number' && u.completion_tokens >= answerMaxTokens)) {
              console.warn(
                `[llm] PARTIAL/TRUNCATED mode=${payload.mode} reason=${r.finishReason ?? '?'} completion_tokens=${u.completion_tokens} maxTokens=${answerMaxTokens} reasoning_tokens=${reasoningTokens}`,
              );
            }
          }
          console.log(`[timings] mode=${payload.mode} retrieve=${retrieveMs ?? '-'}ms ttft=${ttftMs ?? '-'}ms`);
          sendEv({
            requestId: payload.requestId,
            kind: 'done',
            text: r.text,
            usage: u
              ? {
                  promptTokens: u.prompt_tokens,
                  completionTokens: u.completion_tokens,
                  promptCacheHit: u.prompt_cache_hit_tokens,
                  promptCacheMiss: u.prompt_cache_miss_tokens,
                }
              : undefined,
            timings: { retrieveMs, ttftMs },
            ...(r.finishReason ? { finishReason: r.finishReason } : {}),
            ...(r.partial ? { partial: true } : {}),
            ...(r.warning ? { warning: r.warning } : {}),
          });
          if (webPromise) void runSupplement(webPromise, r.text, r.endpoint).catch(() => undefined);
        })
        .catch((e: Error) => {
          if (ac.signal.aborted) return; // user cancelled — not an error
          if (webPromise) sendEv({ requestId: payload.requestId, kind: 'web-done' });
          console.error('[llm] request failed:', e.message);
          sendEv({ requestId: payload.requestId, kind: 'error', message: e.message });
        })
        .finally(() => {
          if (llmControllers.get(payload.requestId) === ac) llmControllers.delete(payload.requestId);
        });
    };
    ipcMain.on(IPC.llmCancel, (_e, requestId: string) => {
      const c = llmControllers.get(requestId);
      c?.abort();
      if (llmControllers.get(requestId) === c) llmControllers.delete(requestId);
      desktopDeltaCoalescer.discardRequest(requestId);
    });

    // P1-5: fold a finished Q&A into the rolling interview memo. Async and
    // off the critical answer path — renderer serializes calls per session.
    ipcMain.handle(
      IPC.memoUpdate,
      async (
        _e,
        p: { memo: string; question: string; answer: string; sessionId?: string },
      ): Promise<string> => {
        const apiKey = settings.getLlmApiKey();
        if (!apiKey) return '';
        const sid = p.sessionId;
        const epoch = sid ? (sessionMemoEpoch.get(sid) ?? 0) : 0;
        const stillCurrent = (): boolean =>
          !sid || (sessionMemoEpoch.get(sid) ?? 0) === epoch;
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 20_000);
        timer.unref?.();
        try {
          const r = await chatOnce(
            { baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey },
            buildMemoUpdateMessages(p.memo ?? '', p.question ?? '', p.answer ?? ''),
            { maxTokens: 700, temperature: 0.2, thinking: toolNoThinking(), signal: ac.signal },
          );
          // Session deleted (or superseded) while the memo LLM was running:
          // neither return a memo nor ingest facts into the deleted index.
          if (!stillCurrent()) return '';
          const memo = clampMemo(r.text);
          if (sid && memo && stillCurrent()) {
            void rag
              .ingestFacts(sid, extractMemoFacts(memo))
              .then((res) => {
                if (res && stillCurrent()) {
                  console.log(`[rag] facts ingest: ${res.added}/${res.total}`);
                }
              });
          }
          return memo;
        } catch (e) {
          if (!ac.signal.aborted) console.warn('[memo] update failed:', (e as Error).message);
          return '';
        } finally {
          clearTimeout(timer);
        }
      },
    );

    // Cheap one-shot translation to Chinese (inline transcript 对照; off-session,
    // no history pollution). Uses the fast text model (deepseek-flash).
    ipcMain.handle(IPC.translateText, async (_e, text: string) => {
      const apiKey = settings.getLlmApiKey();
      if (!apiKey) throw new Error(T().noApiKeyShort);
      const r = await chatStream(
        { baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey },
        buildTranslateMessages(text),
        { onDelta: () => {} },
        undefined,
        { thinking: toolNoThinking() },
      );
      return r.text;
    });

    // ---- R5: screenshot -> vision model. Our own window is excluded from
    // the capture automatically (content protection). ----
    ipcMain.on(
      IPC.shotAsk,
      (_e, payload: { requestId: string; question: string; background?: string; imageDataUrl?: string }) => {
      const ac = new AbortController();
      const sendEv = (ev: LlmEvent): void => {
        if (!ac.signal.aborted) publishLlm(ev);
      };
      const vision = settings.getVisionConfig();
      if (!vision) {
        sendEv({
          requestId: payload.requestId,
          kind: 'error',
          message: T().noVision,
        });
        return;
      }
      llmControllers.set(payload.requestId, ac);
      // region mode provides a pre-cropped image; else capture the full screen
      const imgP = payload.imageDataUrl
        ? Promise.resolve(payload.imageDataUrl)
        : desktopCapturer
            .getSources({ types: ['screen'], thumbnailSize: { width: 1600, height: 900 } })
            .then((sources) => sources[0].thumbnail.toDataURL());
      imgP
        .then(async (dataUrl) => {
          // upgrade P2: OCR prefilter — text-rich REGION shots skip the vision
          // model entirely (fast text LLM, streamable). Optional + best-effort.
          const textKey = settings.getLlmApiKey();
          if (payload.imageDataUrl && settings.data.vision.ocrPrefilter && textKey) {
            const ocr = await ocrDataUrl(payload.imageDataUrl);
            if (ocr.ok && decideRoute(ocr.text) === 'text') {
              console.log(`[ocr] text-rich region (${ocr.text.length} chars in ${ocr.ms}ms) → text LLM`);
              const r = await chatStream(
                { baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey: textKey },
                buildOcrAnswerMessages(ocr.text, payload.question, payload.background || knowledge.text),
                { onDelta: (text) => sendEv({ requestId: payload.requestId, kind: 'delta', text }) },
                ac.signal,
              );
              return r.text;
            }
          }
          return visionChat(
            { baseUrl: vision.baseUrl, model: vision.model, apiKey: vision.apiKey, proxyUrl: vision.proxyUrl },
            buildVisionMessages(payload.question, dataUrl, payload.background || knowledge.text),
            ac.signal,
          );
        })
        .then((text) => {
          if (ac.signal.aborted) return;
          sendEv({ requestId: payload.requestId, kind: 'delta', text });
          sendEv({ requestId: payload.requestId, kind: 'done', text });
        })
        .catch((e: Error) => {
          if (ac.signal.aborted) return;
          console.error('[vision] request failed:', e.message);
          sendEv({ requestId: payload.requestId, kind: 'error', message: e.message });
        })
        .finally(() => {
          if (llmControllers.get(payload.requestId) === ac) llmControllers.delete(payload.requestId);
        });
    });

    // ---- ASR: warm the worker at launch (PLAN §6.3) ----
    asr.onEvent((ev: AsrEvent) => {
      if (ev.kind === 'segment') {
        const e2e = ev.timings.inferEndTs - ev.timings.speechEndTs;
        console.log(
          `[asr] #${ev.id} (${ev.lang ?? '?'}, ${ev.audioMs}ms audio, e2e ${e2e}ms)` +
            (VERBOSE_LOGS ? ` ${ev.text}` : ''),
        );
        // P2: fire-and-forget — the answer path and publishAsr below never wait
        recentSegmentLines.push(ev.text);
        if (recentSegmentLines.length > 6) recentSegmentLines.shift();
        if (settings.data.llm.asyncCorrection === true && looksTechnical(ev.text, correctionGlossaryTerms)) {
          const recent = recentSegmentLines.slice(0, -1);
          void llmCorrectLine(ev.text, recent).then((after) => {
            if (after && after !== ev.text) {
              // The text changed: any speculative retrieval prefetched against
              // the misheard text must not be served for the corrected question.
              specCache.clear();
              publishAsr({ kind: 'segment-revised', id: ev.id, before: ev.text, after });
            }
          });
        }
      } else if (ev.kind === 'ready') {
        console.log(`[asr] ready ep=${ev.ep} load=${ev.loadMs}ms warm=${ev.warmMs}ms gpuSuspect=${ev.gpuSuspect}`);
        if (process.env.MC_E2E_QUIT_ON_ASR_READY === '1') {
          setTimeout(() => app.quit(), 250);
        }
      } else if (ev.kind === 'error') {
        console.error(`[asr] error (fatal=${ev.fatal}): ${ev.message}`);
        // only fatal events belong in the support report — a transient
        // per-segment failure would flood the 50-entry buffer
        if (ev.fatal) recordDiagnosticError('asr', ev.message);
        if (ev.fatal) {
          // engine diagnostics are deliberately English (they end up in logs
          // and in the diagnostics report); the sentence AROUND them is the
          // part the user reads, so it gets localized here
          publishAsr({ ...ev, message: T().asrEngineFail(ev.message) });
          return;
        }
      } else if (ev.kind === 'status') {
        console.log(`[asr] status=${ev.state} queued=${ev.queuedSegments}`);
      }
      publishAsr(ev);
    });

    // First run (or MC_FORCE_ONBOARDING=1 for testing): the wizard owns the
    // whole startup — no overlay window, no ASR worker, no sidecar spawn.
    if (process.env.MC_FORCE_ONBOARDING === '1' || !settings.data.onboarding.completed) {
      openSetupWindow();
    } else {
      startMainApp();
    }
  });

  app.on('second-instance', () => {
    const target = setupWin ?? win;
    if (target?.isMinimized()) target.restore();
    target?.show();
    target?.focus();
  });

  app.on('before-quit', () => {
    quitting = true;
    globalShortcut.unregisterAll();
    tray.destroy();
    void asr.stop();
    void sidecar.stop();
    systemLoopback.stop();
    void companion.dispose();
    destroyConnectWindow(connectWin);
    connectWin = null;
    // the exam window hides instead of closing on ✕; without this explicit
    // destroy its close() handler would veto app.quit() forever
    if (examWin && !examWin.isDestroyed()) destroyExamWindow(examWin);
    examWin = null;
    void rag?.dispose(); // flush the pending index write, stop the embed worker
  });

  /**
   * Still a quit, tray or not: hiding the overlay does NOT close it, so this
   * only fires on a real teardown (app.quit() destroying the windows, or the
   * first-run wizard being closed before completion). A "close to tray" app
   * would return here instead — MeetingAssistant deliberately has no window
   * close button that leaves the app running headless without a window.
   */
  app.on('window-all-closed', () => {
    app.quit();
  });
}
