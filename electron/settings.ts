/**
 * Settings store: plain JSON file + OS-encrypted secrets (safeStorage).
 * HARD RULE (PLAN §3.2, Natively lesson): no Chromium DOM storage / LevelDB
 * for anything that matters. Load failures fall back to defaults — the app
 * must always boot.
 *
 * Dependencies are injected (file path + cipher) so this is unit-testable
 * without Electron.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'fs';
import { dirname } from 'path';
import type {
  OnboardingCompletePayload,
  OnboardingProgressPatch,
  OnboardingState,
  ProviderSlot,
  ProviderVerification,
  PublicSettings,
  SettingsFile,
  SettingsPatch,
  UiLang,
} from '../shared/protocol';
import {
  DEFAULT_ANSWER_TEMPERATURE,
  DEFAULT_EXPERTISE,
  DEFAULT_RICHNESS,
  isExpertise,
  isRichness,
  sanitizeAnswerTemperature,
} from '../shared/answerStyle';
import { PROMPT_OVERRIDE_MAX_CHARS, clampText, resolveActivePersona, sanitizePersonas } from '../shared/personas';
import {
  COMPANION_CONTROL_GRANTS,
  clampPanelAlpha,
  clampRailSplit,
  PANEL_ALPHA_DEFAULT,
  RAIL_SPLIT_DEFAULT,
} from '../shared/protocol';
import { defaultHotkeysForPlatform, overlayAlphaSupported } from '../shared/platform';
import {
  findPresetById,
  presetsForCapability,
  providerIdForEndpoint,
} from '../shared/providerCatalog';
import {
  DEFAULT_SEARCH_MAX_RESULTS,
  DEFAULT_SEARCH_PROVIDER,
  DEFAULT_SEARCH_TIMEOUT_MS,
} from '../shared/searchProviders';

export interface SecretCipher {
  available(): boolean;
  /**
   * true only for OS-backed encryption. The plain fallback sets it to false so
   * the store can tell the UI that keys are merely obfuscated on this machine
   * (PublicSettings.weakCrypto).
   */
  readonly secure: boolean;
  /** plaintext -> base64 ciphertext */
  encrypt(plain: string): string;
  /** base64 ciphertext -> plaintext */
  decrypt(b64: string): string;
}

/** Fallback when OS encryption is unavailable: marked base64 (obfuscation only). */
export const plainCipher: SecretCipher = {
  available: () => true,
  secure: false,
  encrypt: (plain) => `plain:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (b64) =>
    b64.startsWith('plain:') ? Buffer.from(b64.slice(6), 'base64').toString('utf8') : '',
};

export function defaultSettings(platform: string = process.platform): SettingsFile {
  const hotkeys = defaultHotkeysForPlatform(platform);
  return {
    version: 2,
    // A brand new profile has never seen the wizard; the setup window owns
    // startup until it completes (electron/main.ts gating).
    // MC_DEV_DEFAULT_LOCAL_ASR=1 keeps the pre-wizard developer workflow:
    // the defaults below already select the local Fun-ASR sidecar, so all the
    // flag has to do is let boot go straight to the main window.
    onboarding: {
      schemaVersion: 1,
      completed: process.env.MC_DEV_DEFAULT_LOCAL_ASR === '1',
    },
    llm: {
      baseUrl: 'https://api.deepseek.com/v1',
      // deepseek-flash reads images too, so 截图做题 needs no second provider.
      // It replaces 'deepseek-chat' / 'deepseek-v4.1-flash': DeepSeek now accepts
      // only 'deepseek-flash' and 'deepseek-v4-pro' and 400s on anything else.
      model: 'deepseek-flash',
      answerLang: 'chinese',
      answerWithVision: false,
      // v1.0.1: answers must not pay for hidden reasoning unless the user asks
      // for it — 'off' sends the provider's explicit disable field.
      thinking: 'off',
      answerRichness: DEFAULT_RICHNESS,
      answerExpertise: DEFAULT_EXPERTISE,
      answerTemperature: DEFAULT_ANSWER_TEMPERATURE,
      // Speculative answering (shared/speculativeAsk.ts): answer the moment a
      // line closes instead of waiting out the 1100 ms collapse window, and
      // retract if the next line turns out to continue it. Measured, the wait
      // buys certainty at the price of the whole user-visible delay; a wrong
      // guess costs one discarded call, bounded by SPEC_MAX_RETRACTS and never
      // applied to an answer already on screen. On by default since v1.0.4 —
      // `speculativeAskMigrated` lets an existing profile that never chose keep
      // this value while a profile that DID choose keeps its own.
      speculativeAsk: true,
      // P2: async LLM correction of the transcript. On by default (user decision
      // 2026-12-23): it costs one extra call per term-like line and visibly
      // rewrites bubbles, so the UI keeps a one-click off switch.
      asyncCorrection: true,
      personas: [],
      activePersonaId: '',
      // upgrade P1: routing off by default — single provider stays the zero-
      // config path; byKind/fallbackChain are opt-in via settings UI
      routing: { enabled: false, byKind: {}, fallbackChain: [] },
    },
    vision: {
      // upgrade P2: off by default — needs tesseract.js + language data
      ocrPrefilter: false,
    },
    asr: {
      language: 'auto',
      // default = local Fun-ASR-Nano via the auto-spawned sidecar: free,
      // private, zh+en good with punctuation (user decision 2026-07-10)
      backend: 'local-realtime',
      cloud: {},
      realtime: {},
      localRealtime: { model: 'fun-asr-nano' },
      // upgrade P1: whisper-only accuracy by default; the moonshine fast lane
      // is an explicit opt-in (it downloads a ~30 MB English model)
      strategy: 'balanced',
      moonshineEnabled: false,
      // P0-2: keep one WS session per channel open instead of closing it on
      // every VAD utterance. Off until measured — the per-utterance finalize is
      // what produced the 872–882 ms local e2e (guide §5.2).
      streamMode: 'per-utterance',
      // P1-2: local pinyin correction. On by default (user decision 2026-12-23);
      // 'dry-run' logs what it WOULD change without touching the text, which is
      // the safe way to audit mis-changes before trusting it.
      localCorrection: 'on',
      // P1-1: domain terms cost no latency and fix exactly the errors a later
      // correction pass would have to risk fixing; on by default.
      glossary: { enabled: true, manual: [], vocabularyId: '' },
    },
    ui: {
      stealth: true,
      hotkeyToggle: hotkeys.toggle,
      hotkeyShot: hotkeys.shot,
      hotkeyAnswer: hotkeys.answer,
      hotkeyInteract: hotkeys.interact,
      passThroughInStealth: true,
      railSplit: RAIL_SPLIT_DEFAULT,
      // ⑧ 1 = each theme's own backdrop alpha, so the new slider ships
      // untouched-looking and only fades the panel once the user drags it
      panelAlpha: PANEL_ALPHA_DEFAULT,
      // v1.0.1 ②: the focus card is the point of the main view, so the history
      // list starts folded and the user opens it when they want to browse
      answerHistoryOpen: false,
      // medium = 16px answer body (was 13px) — readable at a glance mid-interview
      fontScale: 'medium',
      theme: 'dark',
      // opt-in only: a meeting copilot has no business starting itself
      autoLaunch: false,
      // Linux ships on XWayland: native Wayland offers no global shortcut grab,
      // and the hotkey is how a hidden window is summoned back. See
      // shared/platform.ts linuxOzonePlatform.
      displayBackend: platform === 'linux' ? ('x11' as const) : ('auto' as const),
      trayNoticeShown: false,
    },
    audio: {
      micEnabled: false,
      // upgrade P1.5: the renderer Web Audio pipeline stays the default; the
      // napi-rs native loopback is an opt-in (artifact may not be built)
      // Linux defaults to the main-process PipeWire tap: it is the only route to
      // system audio there (no display-media loopback token, no monitor device
      // for getUserMedia). Windows keeps 'webaudio' because its getDisplayMedia
      // loopback needs no extra package; macOS has no tap at all.
      captureBackend: (platform === 'linux' ? 'native' : 'webaudio') as 'webaudio' | 'native',
    },
    // upgrade P0: RAG on by default but fully lazy — the embed worker only
    // spawns on first ingest/search, so a disabled/offline machine pays nothing
    rag: {
      enabled: true,
      model: 'bge-m3',
      // 5, not 3: measured on the interview KB's own question set, topK=3 cannot
      // even cover the expected files for a cross-document question (a "零拷贝"
      // ask spans BASE-12 / P19-01 / BASE-16). Retrieval is cheap; a missing
      // source is not recoverable downstream.
      topK: 5,
      minScore: 0.2,
      // huggingface.co is unreachable from mainland networks; the mirror is
      // the honest default and can be overridden (or pointed back at HF)
      remoteHost: 'https://hf-mirror.com',
      // empty = no pre-chunked knowledge base bound
      kbIndex: '',
      // KB-1: size the recall block and word it by confidence. On by default —
      // the old behaviour fed the same 2000 chars of uncached prefill whether
      // the material matched or not.
      tieredInjection: true,
    },
    // web search stays OFF: it is the knowledge-base-miss fallback, needs a key
    // the user must supply, and is the one answer path that leaves the machine
    webSearch: {
      enabled: false,
      providerId: DEFAULT_SEARCH_PROVIDER,
      maxResults: DEFAULT_SEARCH_MAX_RESULTS,
      timeoutMs: DEFAULT_SEARCH_TIMEOUT_MS,
    },
    // 做题模式: banks start unbound; local OCR preferred; no web unless asked
    exam: {
      banks: {},
      subMode: 'aptitude',
      preferOcr: true,
      webFallback: false,
      hotkeyOpen: platform === 'darwin' ? 'Command+Alt+B' : 'Control+Alt+B',
      hotkeyAsk: platform === 'darwin' ? 'Command+Alt+S' : 'Control+Alt+S',
    },
    // nothing listens on a LAN port until the user turns this on
    companion: {
      enabled: false,
      port: 18765,
      pushExam: true,
      pushInterview: true,
      pushTranscript: true,
      pushScreenshot: true,
      useHttps: true,
      hotkeyToPhone: false,
      jpegQuality: 80,
      maxDim: 1920,
      // ⑦ remote control is on by default: pairing already requires the code
      // that only ever appears on this screen
      allowControl: true,
      allowItems: { ...COMPANION_CONTROL_GRANTS },
    },
    update: {
      // The one unsolicited outbound request the app can make, so it starts off:
      // README promises no telemetry, and a check the user never asked for would
      // contradict it. The tray item works regardless of this flag.
      autoCheck: false,
      apiBase: '',
      lastCheckedAt: 0,
      // v1.0.4: the switch that lets the app download and install a release.
      // Off — see shared/updateInstall.ts for what it takes to turn it on.
      autoUpdate: false,
    },
  };
}

/** last <=4 characters of a key — the only fragment ever shown to the user. */
export function apiKeyHint(plain: string): string | undefined {
  const key = plain.trim();
  return key ? key.slice(-4) : undefined;
}

/**
 * Integer bound for a setting the renderer (and therefore a hand-edited
 * settings.json) can put anything into. NaN/Infinity/absent all land on `def`
 * rather than poisoning a port or a JPEG quality with NaN.
 */
function clampInt(value: number | undefined, min: number, max: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * DeepSeek model names that stopped being accepted on 2026-09-16. The API now
 * lists exactly two (`deepseek-flash`, `deepseek-v4-pro`) and rejects the rest
 * with HTTP 400 "The supported API model names are …" — which reaches the user
 * as a failed answer, not as something they can act on. A profile written by an
 * older build still holds the old name, so it is rewritten on load.
 *
 * Scoped to DeepSeek's own endpoint on purpose: a relay that still fronts the
 * old names under a different baseUrl is left exactly as the user typed it.
 */
const RETIRED_DEEPSEEK_MODELS: Record<string, string> = {
  'deepseek-chat': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4.1-flash': 'deepseek-flash',
};

/** preset ids retired with those models — an old routing lane keeps working. */
const RETIRED_PRESET_IDS: Record<string, string> = {
  'deepseek.text.v41flash': 'deepseek.text.fast',
  'deepseek.text.thinking': 'deepseek.text.deep',
};

function isDeepSeekEndpoint(baseUrl: string | undefined): boolean {
  const deepseek = findPresetById('deepseek.text.fast')?.baseUrl;
  if (!deepseek) return false;
  const norm = (u: string): string => u.trim().replace(/\/+$/, '').toLowerCase();
  return !!baseUrl && norm(baseUrl) === norm(deepseek);
}

/**
 * Rewrite a retired model name in one endpoint slot. `inheritedBaseUrl` is the
 * endpoint this slot falls back to when it names no baseUrl of its own — the
 * vision slot rides on the text provider that way, and it is still DeepSeek.
 * The slot's own baseUrl (or its absence) is never touched, so `inherited`
 * stays answerable from the file.
 */
function withRetiredModels<T extends { baseUrl?: string; model?: string }>(
  slot: T,
  inheritedBaseUrl: string | undefined = undefined,
): T {
  const model = slot.model?.trim();
  if (!model) return slot;
  const endpoint = slot.baseUrl?.trim() ? slot.baseUrl : inheritedBaseUrl;
  if (!isDeepSeekEndpoint(endpoint)) return slot;
  const replacement = RETIRED_DEEPSEEK_MODELS[model];
  return replacement ? { ...slot, model: replacement } : slot;
}

/** P1-2: only the three known local-correction modes are accepted */
function isLocalCorrectionMode(v: unknown): v is 'off' | 'dry-run' | 'on' {
  return v === 'off' || v === 'dry-run' || v === 'on';
}

/**
 * Per-section spread merge against the defaults. Unknown keys in the stored
 * file survive (forward compatibility); missing ones get the default.
 *
 * Exported for unit tests of the one-shot migrations; every caller inside this
 * module goes through it too, so a migration can never apply on one path and be
 * skipped on another.
 */
export function mergeSettingsWithDefaults(
  raw: Partial<SettingsFile>,
  defaults: SettingsFile,
): SettingsFile {
  const dr = defaults.llm.routing ?? { enabled: false, byKind: {}, fallbackChain: [] as string[] };
  const byKind: Record<string, string> = { ...dr.byKind, ...raw.llm?.routing?.byKind };
  for (const [kind, id] of Object.entries(byKind)) {
    if (RETIRED_PRESET_IDS[id]) byKind[kind] = RETIRED_PRESET_IDS[id];
  }
  const llm = withRetiredModels({ ...defaults.llm, ...raw.llm });
  // One-shot: a file written before v1.0.4 carries `speculativeAsk: false`
  // because that WAS the default, not because the user picked it. With no
  // marker, take the new default and stamp the marker so the next choice is
  // honoured; with the marker, the stored value is the user's answer. A file
  // with no `llm` section at all already lands on the default — stamping it
  // would record a decision nobody made.
  if (raw.llm && raw.llm.speculativeAskMigrated !== true) {
    llm.speculativeAsk = defaults.llm.speculativeAsk;
    llm.speculativeAskMigrated = true;
  }
  // The ladder and the persona library arrive from the same untrusted place as
  // every other stored key, but their readers are main, not the renderer: an
  // off-ladder rung throws inside the prompt builder on every answer, and an
  // untrimmed library blows the byte-stable prefix the patch path guards.
  const richness = raw.llm?.answerRichness;
  const expertise = raw.llm?.answerExpertise;
  const personas = raw.llm?.personas;
  return {
    version: 2,
    onboarding: { ...defaults.onboarding, ...raw.onboarding, schemaVersion: 1 },
    llm: {
      ...llm,
      answerRichness: isRichness(richness) ? richness : defaults.llm.answerRichness,
      answerExpertise: isExpertise(expertise) ? expertise : defaults.llm.answerExpertise,
      answerTemperature: sanitizeAnswerTemperature(raw.llm?.answerTemperature),
      asyncCorrection: raw.llm?.asyncCorrection ?? defaults.llm.asyncCorrection,
      personas: personas === undefined ? llm.personas : sanitizePersonas(personas),
      routing: {
        ...dr,
        ...raw.llm?.routing,
        byKind,
        fallbackChain: (raw.llm?.routing?.fallbackChain ?? dr.fallbackChain ?? []).map(
          (id) => RETIRED_PRESET_IDS[id] ?? id,
        ),
      },
    },
    // the vision slot with no baseUrl of its own runs on the text endpoint
    vision: withRetiredModels({ ...defaults.vision, ...raw.vision }, llm.baseUrl),
    asr: {
      ...defaults.asr,
      ...raw.asr,
      cloud: { ...defaults.asr.cloud, ...raw.asr?.cloud },
      realtime: { ...defaults.asr.realtime, ...raw.asr?.realtime },
      localRealtime: { ...defaults.asr.localRealtime, ...raw.asr?.localRealtime },
      strategy: raw.asr?.strategy ?? defaults.asr.strategy,
      moonshineEnabled: raw.asr?.moonshineEnabled ?? defaults.asr.moonshineEnabled,
      // anything other than the exact string falls back to the default: a
      // hand-edited value must not silently switch the engine's lifecycle
      streamMode: raw.asr?.streamMode === 'persistent' ? 'persistent' : 'per-utterance',
      localCorrection: isLocalCorrectionMode(raw.asr?.localCorrection)
        ? raw.asr!.localCorrection!
        : defaults.asr.localCorrection,
      // the term list is user text from disk: sanitized on the way in, exactly
      // like personas, because it reaches a provider request verbatim
      glossary: {
        enabled: raw.asr?.glossary?.enabled !== false,
        manual: Array.isArray(raw.asr?.glossary?.manual)
          ? raw.asr.glossary.manual.filter((t): t is string => typeof t === 'string').slice(0, 200)
          : [],
        vocabularyId:
          typeof raw.asr?.glossary?.vocabularyId === 'string' ? raw.asr.glossary.vocabularyId : '',
      },
    },
    ui: { ...defaults.ui, ...raw.ui },
    audio: { ...defaults.audio, ...raw.audio },
    rag: { ...defaults.rag, ...raw.rag },
    webSearch: { ...defaults.webSearch, ...raw.webSearch },
    exam: {
      ...defaults.exam,
      ...raw.exam,
      // per-sub-mode bindings merge per key, and undefined must not delete a
      // binding the user still has (the patch uses null for that instead)
      banks: { ...defaults.exam.banks, ...raw.exam?.banks },
    },
    companion: {
      ...defaults.companion,
      ...raw.companion,
      // grants merge per key: a file naming only some of the eight must not
      // revoke the ones it never mentions
      allowItems: { ...COMPANION_CONTROL_GRANTS, ...raw.companion?.allowItems },
    },
    // `autoUpdate` is the one setting that ends with the app running an
    // installer, so a hand-edited file has to say exactly `true` — anything
    // else, including "yes"/1/"on", lands back off rather than being coerced on
    // by JS truthiness.
    update: { ...defaults.update, ...raw.update, autoUpdate: raw.update?.autoUpdate === true },
  };
}

/**
 * v1 -> v2 settings migration. Pure: no fs, no electron, no cipher — so it is
 * unit-testable and can never damage the file it is reading from.
 *
 * Guarantees:
 *  - `apiKeyEnc` ciphertexts are carried over byte-for-byte (we cannot decrypt
 *    here, and re-encrypting would need safeStorage);
 *  - baseUrl / model / proxy / backend / ui / audio are untouched;
 *  - `providerId` is inferred from the catalog by exact baseUrl+model match,
 *    falling back to 'custom';
 *  - a settings file EXISTS, so this user already configured the app by hand:
 *    onboarding is marked completed (grandfathered) and the wizard never
 *    hijacks their next launch.
 *
 * `apiKeyHint` is deliberately NOT back-filled: the plaintext is unavailable
 * during migration. Hints appear the next time a key is saved.
 *
 * Throws on input that is not a JSON object; the caller keeps the original
 * file untouched and boots with defaults.
 */
export function migrateSettingsV1ToV2(
  v1: unknown,
  platform: string = process.platform,
): SettingsFile {
  if (!v1 || typeof v1 !== 'object' || Array.isArray(v1)) {
    throw new Error('settings: v1 payload is not a JSON object');
  }
  const raw = v1 as Partial<SettingsFile>;
  const next = mergeSettingsWithDefaults(raw, defaultSettings(platform));

  // existing users are grandfathered past the wizard; keep any progress fields
  // a re-run may already have written. `migratedFromV1` is what lets the main
  // window tell a hand-configured profile from one the wizard produced, so the
  // upgrade notice only reaches the former.
  next.onboarding = {
    ...next.onboarding,
    schemaVersion: 1,
    completed: true,
    migratedFromV1: true,
  };

  next.llm.providerId = providerIdForEndpoint(next.llm.baseUrl, next.llm.model, 'text-llm');
  if (next.vision.baseUrl && next.vision.model) {
    next.vision.providerId = providerIdForEndpoint(
      next.vision.baseUrl,
      next.vision.model,
      'vision',
    );
  }

  const rt = next.asr.realtime;
  const cl = next.asr.cloud;
  const rtProvider =
    rt?.baseUrl && rt?.model
      ? providerIdForEndpoint(rt.baseUrl, rt.model, 'asr-realtime')
      : undefined;
  const clProvider =
    cl?.baseUrl && cl?.model ? providerIdForEndpoint(cl.baseUrl, cl.model, 'asr-segment') : undefined;
  // the active backend decides which slot names the provider; local backends
  // have no cloud provider at all, so the field stays absent
  const asrProvider = next.asr.backend === 'cloud' ? clProvider ?? rtProvider : rtProvider ?? clProvider;
  if (asrProvider) next.asr.providerId = asrProvider;

  return next;
}

export class SettingsStore {
  data: SettingsFile;
  /** true when this boot upgraded a v1 file (main logs it once) */
  readonly migratedFromV1: boolean = false;
  /** true when this boot applied a v2-era one-shot default change */
  readonly migratedDefaults: boolean = false;
  /** raw v1 text kept until the first v2 save writes settings.json.bak */
  private pendingBackup: string | null = null;

  constructor(
    private readonly filePath: string,
    private readonly cipher: SecretCipher,
    /** UI language when the user never chose one (derived from OS locale) */
    private readonly fallbackUiLang: UiLang = 'zh',
  ) {
    const loaded = this.loadFromDisk();
    this.data = loaded.data;
    this.migratedFromV1 = loaded.migrated;
    this.migratedDefaults = loaded.defaultsMigrated;
    if (loaded.migrated || loaded.defaultsMigrated) {
      // persist eagerly so the .bak escape hatch exists immediately; a failure
      // here (read-only dir) must never take the app down
      try {
        this.save();
      } catch (e) {
        console.warn('[settings] could not persist the v2 migration:', (e as Error).message);
      }
    }
  }

  private loadFromDisk(): { data: SettingsFile; migrated: boolean; defaultsMigrated: boolean } {
    const defaults = defaultSettings();
    if (!existsSync(this.filePath)) return { data: defaults, migrated: false, defaultsMigrated: false };

    let text: string;
    let raw: unknown;
    try {
      text = readFileSync(this.filePath, 'utf8');
      raw = JSON.parse(text);
    } catch (e) {
      // corrupt or unreadable: boot with defaults and leave the file ALONE
      console.warn('[settings] failed to load, using defaults:', (e as Error).message);
      return { data: defaults, migrated: false, defaultsMigrated: false };
    }

    const version = (raw as { version?: unknown } | null)?.version;
    if (version === 2) {
      const r = raw as Partial<SettingsFile>;
      const data = mergeSettingsWithDefaults(r, defaults);
      // A v2 file that predates a one-shot default change must have the marker
      // written now, whether or not the value actually changed: the marker is
      // what ends the migration. Reporting only differences left a profile that
      // happened to store `true` re-evaluating the branch on every boot.
      const defaultsMigrated = !!r.llm && r.llm.speculativeAskMigrated !== true;
      return { data, migrated: false, defaultsMigrated };
    }

    // anything older (v1, or a file written before `version` existed)
    try {
      const data = migrateSettingsV1ToV2(raw);
      this.pendingBackup = text;
      console.log(`[settings] migrated settings.json v${String(version ?? 1)} -> v2`);
      return { data, migrated: true, defaultsMigrated: false };
    } catch (e) {
      console.warn('[settings] migration failed, using defaults:', (e as Error).message);
      return { data: defaults, migrated: false, defaultsMigrated: false };
    }
  }

  save(): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    if (this.pendingBackup !== null) {
      const bak = `${this.filePath}.bak`;
      const original = this.pendingBackup;
      this.pendingBackup = null; // one attempt; never loop on a failing disk
      try {
        // an existing .bak is an older original — do not overwrite it
        if (!existsSync(bak)) writeFileSync(bak, original, 'utf8');
      } catch (e) {
        console.warn('[settings] could not write settings.json.bak:', (e as Error).message);
      }
    }
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  // ---- onboarding ----

  getOnboarding(): OnboardingState {
    return { ...this.data.onboarding };
  }

  /** 保存并稍后继续 / dismissing the upgrade notice — never flips `completed` */
  saveOnboardingProgress(patch: OnboardingProgressPatch): OnboardingState {
    this.data.onboarding = {
      ...this.data.onboarding,
      ...stripUndefined(patch),
      schemaVersion: 1,
    };
    this.save();
    return this.getOnboarding();
  }

  /** the wizard finished; the main window may take over */
  completeOnboarding(payload: OnboardingCompletePayload = {}): OnboardingState {
    this.data.onboarding = {
      ...this.data.onboarding,
      ...stripUndefined(payload),
      schemaVersion: 1,
      completed: true,
      completedAt: new Date().toISOString(),
    };
    this.save();
    return this.getOnboarding();
  }

  applyPatch(patch: SettingsPatch): void {
    if (patch.llm) {
      const {
        apiKey,
        routing,
        routeKeys,
        thinking,
        answerRichness,
        answerExpertise,
        personas,
        promptPersona,
        promptStyle,
        promptExtra,
        ...rest
      } = patch.llm;
      // '' (UI: 跟随默认) clears back to unset — stripUndefined alone cannot
      // express "remove this key"
      if (thinking === '') delete this.data.llm.thinking;
      else if (thinking !== undefined) this.data.llm.thinking = thinking;
      // The two rungs are pulled out of `rest` on purpose: they end up in the
      // byte-stable prompt prefix, and an off-ladder value makes
      // buildStyleDirectives throw, which fails every later answer with no
      // visible cause. Same fallback rule as the read from disk — an unknown
      // rung becomes the default rather than rejecting the whole patch, because
      // the patch carries unrelated fields the form expects to have saved.
      if (answerRichness !== undefined) {
        this.data.llm.answerRichness = isRichness(answerRichness)
          ? answerRichness
          : DEFAULT_RICHNESS;
      }
      if (answerExpertise !== undefined) {
        this.data.llm.answerExpertise = isExpertise(answerExpertise)
          ? answerExpertise
          : DEFAULT_EXPERTISE;
      }
      Object.assign(this.data.llm, stripUndefined(rest));
      this.data.llm.answerTemperature = sanitizeAnswerTemperature(this.data.llm.answerTemperature);
      // A saved toggle IS the user's answer — stamp the one-shot marker so a
      // later default change can never overwrite it.
      if (patch.llm.speculativeAsk !== undefined) this.data.llm.speculativeAskMigrated = true;
      // the library is whole-list-replaced and trimmed here, so the renderer
      // can never store more than the prompt budget by patching directly
      if (personas !== undefined) this.data.llm.personas = sanitizePersonas(personas);
      for (const [key, value] of [
        ['promptPersona', promptPersona],
        ['promptStyle', promptStyle],
        ['promptExtra', promptExtra],
      ] as const) {
        if (value === '') delete this.data.llm[key];
        else if (value !== undefined) this.data.llm[key] = clampText(value, PROMPT_OVERRIDE_MAX_CHARS);
      }
      // deleting the persona that was in use must not leave a dangling pointer
      if (
        this.data.llm.activePersonaId &&
        !resolveActivePersona(this.data.llm.personas ?? [], this.data.llm.activePersonaId)
      ) {
        this.data.llm.activePersonaId = '';
      }
      if (routing) {
        const cur = this.data.llm.routing ?? { enabled: false, byKind: {}, fallbackChain: [] as string[] };
        this.data.llm.routing = {
          ...cur,
          ...stripUndefined(routing),
          byKind: { ...cur.byKind, ...routing.byKind },
          fallbackChain: routing.fallbackChain ?? cur.fallbackChain,
        };
      }
      if (routeKeys) {
        this.data.llm.routeKeys = { ...(this.data.llm.routeKeys ?? {}) };
        for (const [presetId, entry] of Object.entries(routeKeys)) {
          const prev = this.data.llm.routeKeys[presetId] ?? {};
          if (entry.apiKey === '') {
            // '' clears the preset's key slot
            const { apiKeyEnc: _drop, apiKeyHint: _dropHint, ...restMeta } = prev;
            if (Object.keys(restMeta).length === 0) {
              delete this.data.llm.routeKeys[presetId];
            } else {
              this.data.llm.routeKeys[presetId] = restMeta;
            }
          } else if (entry.apiKey !== undefined) {
            this.data.llm.routeKeys[presetId] = {
              ...prev,
              apiKeyEnc: this.cipher.encrypt(entry.apiKey),
              apiKeyHint: apiKeyHint(entry.apiKey),
            };
          }
        }
      }
      if (apiKey !== undefined) {
        this.writeKey(this.data.llm, apiKey, rest.verification !== undefined);
      }
    }
    if (patch.vision) {
      const { apiKey, ...rest } = patch.vision;
      Object.assign(this.data.vision, stripUndefined(rest));
      if (apiKey !== undefined) {
        this.writeKey(this.data.vision, apiKey, rest.verification !== undefined);
      }
    }
    if (patch.asr) {
      const { cloud, realtime, localRealtime, ...rest } = patch.asr;
      if (rest.streamMode !== undefined) {
        rest.streamMode = rest.streamMode === 'persistent' ? 'persistent' : 'per-utterance';
      }
      if (rest.localCorrection !== undefined && !isLocalCorrectionMode(rest.localCorrection)) {
        rest.localCorrection = defaultSettings().asr.localCorrection;
      }
      Object.assign(this.data.asr, stripUndefined(rest));
      if (localRealtime) {
        this.data.asr.localRealtime = {
          ...this.data.asr.localRealtime,
          ...stripUndefined(localRealtime),
        };
      }
      if (cloud) {
        const { apiKey, ...crest } = cloud;
        this.data.asr.cloud = { ...this.data.asr.cloud, ...stripUndefined(crest) };
        if (apiKey !== undefined) {
          this.writeKey(this.data.asr.cloud, apiKey, crest.verification !== undefined);
        }
      }
      if (realtime) {
        const { apiKey, ...rrest } = realtime;
        this.data.asr.realtime = { ...this.data.asr.realtime, ...stripUndefined(rrest) };
        if (apiKey !== undefined) {
          this.writeKey(this.data.asr.realtime, apiKey, rrest.verification !== undefined);
        }
      }
    }
    if (patch.ui) Object.assign(this.data.ui, stripUndefined(patch.ui));
    if (patch.audio) Object.assign(this.data.audio, stripUndefined(patch.audio));
    if (patch.rag) Object.assign(this.data.rag, stripUndefined(patch.rag));
    if (patch.webSearch) {
      const { apiKey, ...rest } = patch.webSearch;
      this.data.webSearch = { ...this.data.webSearch, ...stripUndefined(rest) };
      if (apiKey !== undefined) {
        this.writeKey(this.data.webSearch, apiKey, false);
      }
    }
    if (patch.exam) {
      const { banks, persona, ...rest } = patch.exam;
      this.data.exam = { ...this.data.exam, ...stripUndefined(rest) };
      if (banks) {
        const next = { ...(this.data.exam.banks ?? {}) } as Record<string, string | undefined>;
        for (const [mode, dir] of Object.entries(banks)) {
          // undefined keeps the binding, null/'' removes it (the UI can unbind
          // one sub-mode without touching the others)
          if (dir === null || dir === '') delete next[mode];
          else if (dir !== undefined) next[mode] = dir;
        }
        this.data.exam.banks = next;
      }
      if (persona === null) delete this.data.exam.persona;
      else if (persona) this.data.exam.persona = persona;
    }
    if (patch.companion) {
      const { allowItems, ...rest } = patch.companion;
      this.data.companion = { ...this.data.companion, ...stripUndefined(rest) };
      if (allowItems) {
        // the phone and the settings page both write one grant at a time
        this.data.companion.allowItems = {
          ...COMPANION_CONTROL_GRANTS,
          ...this.data.companion.allowItems,
          ...stripUndefined(allowItems),
        };
      }
    }
    if (patch.update) {
      this.data.update = { ...this.data.update, ...stripUndefined(patch.update) };
      // same strict rule as the file merge above: this is the path that turns
      // the installer on, so only a literal true counts
      if (patch.update.autoUpdate !== undefined) {
        this.data.update.autoUpdate = patch.update.autoUpdate === true;
      }
    }
    this.save();
  }

  /**
   * Persist the outcome of a connection test into one provider slot.
   *
   * Deliberately NOT routed through {@link applyPatch}: the `settings:set`
   * handler restarts the ASR engine whenever `asr.cloud` / `asr.realtime` is
   * present in a patch, so recording "the realtime key tested OK" that way
   * would bounce a live transcription session every time the user pressed
   * 重新测试. This writes the one field and saves, nothing else.
   */
  recordVerification(slot: ProviderSlot, verification: ProviderVerification): void {
    const value: ProviderVerification = { ...verification };
    switch (slot) {
      case 'llm':
        this.data.llm.verification = value;
        break;
      case 'vision':
        this.data.vision.verification = value;
        break;
      case 'asr-cloud':
        this.data.asr.cloud = { ...this.data.asr.cloud, verification: value };
        break;
      case 'asr-realtime':
        this.data.asr.realtime = { ...this.data.asr.realtime, verification: value };
        break;
    }
    this.save();
  }

  /**
   * Encrypt a plaintext key into a slot and derive its display hint main-side.
   * '' clears the slot. A key change invalidates the stored verification
   * unless the very same patch supplied a fresh one.
   */
  private writeKey(
    slot: { apiKeyEnc?: string; apiKeyHint?: string; verification?: ProviderVerification },
    apiKey: string,
    keepVerification: boolean,
  ): void {
    if (apiKey === '') {
      slot.apiKeyEnc = undefined;
      slot.apiKeyHint = undefined;
    } else {
      slot.apiKeyEnc = this.cipher.encrypt(apiKey);
      slot.apiKeyHint = apiKeyHint(apiKey);
    }
    if (!keepVerification) slot.verification = undefined;
  }

  getPublic(): PublicSettings {
    const d = this.data;
    return {
      version: 2,
      // the renderer must be able to warn before it hands over a plaintext key
      weakCrypto: !this.cipher.secure,
      onboarding: { ...d.onboarding },
      llm: {
        baseUrl: d.llm.baseUrl,
        model: d.llm.model,
        answerLang: d.llm.answerLang,
        answerWithVision: !!d.llm.answerWithVision,
        apiKeySet: !!d.llm.apiKeyEnc,
        providerId: d.llm.providerId,
        apiKeyHint: d.llm.apiKeyHint,
        verification: d.llm.verification,
        thinking: d.llm.thinking,
        thinkingByPreset: d.llm.thinkingByPreset ?? {},
        answerRichness: d.llm.answerRichness ?? DEFAULT_RICHNESS,
        answerExpertise: d.llm.answerExpertise ?? DEFAULT_EXPERTISE,
        answerTemperature: d.llm.answerTemperature ?? DEFAULT_ANSWER_TEMPERATURE,
        speculativeAsk: !!d.llm.speculativeAsk,
        asyncCorrection: d.llm.asyncCorrection !== false,
        personas: d.llm.personas ?? [],
        activePersonaId: d.llm.activePersonaId ?? '',
        promptPersona: d.llm.promptPersona,
        promptStyle: d.llm.promptStyle,
        promptExtra: d.llm.promptExtra,
        routing: {
          enabled: !!d.llm.routing?.enabled,
          byKind: d.llm.routing?.byKind ?? {},
          fallbackChain: d.llm.routing?.fallbackChain ?? [],
        },
        // routing-target key metadata only — never the key itself
        routeKeys: Object.fromEntries(
          Object.entries(d.llm.routeKeys ?? {}).map(([presetId, slot]) => [
            presetId,
            { apiKeySet: !!slot.apiKeyEnc, apiKeyHint: slot.apiKeyHint },
          ]),
        ),
      },
      vision: {
        baseUrl: d.vision.baseUrl,
        model: d.vision.model,
        proxyUrl: d.vision.proxyUrl,
        apiKeySet: !!d.vision.apiKeyEnc,
        ocrPrefilter: !!d.vision.ocrPrefilter,
        providerId: d.vision.providerId,
        apiKeyHint: d.vision.apiKeyHint,
        verification: d.vision.verification,
      },
      asr: {
        language: d.asr.language,
        modelsDir: d.asr.modelsDir,
        backend: d.asr.backend ?? 'local',
        providerId: d.asr.providerId,
        cloud: {
          baseUrl: d.asr.cloud?.baseUrl,
          model: d.asr.cloud?.model,
          apiKeySet: !!d.asr.cloud?.apiKeyEnc,
          apiKeyHint: d.asr.cloud?.apiKeyHint,
          verification: d.asr.cloud?.verification,
        },
        realtime: {
          baseUrl: d.asr.realtime?.baseUrl,
          model: d.asr.realtime?.model,
          apiKeySet: !!d.asr.realtime?.apiKeyEnc,
          apiKeyHint: d.asr.realtime?.apiKeyHint,
          verification: d.asr.realtime?.verification,
        },
        localRealtime: { model: d.asr.localRealtime?.model },
        strategy: d.asr.strategy ?? 'balanced',
        moonshineEnabled: !!d.asr.moonshineEnabled,
        streamMode: d.asr.streamMode === 'persistent' ? 'persistent' : 'per-utterance',
        localCorrection: isLocalCorrectionMode(d.asr.localCorrection) ? d.asr.localCorrection : 'on',
        glossary: {
          enabled: d.asr.glossary?.enabled !== false,
          manual: d.asr.glossary?.manual ?? [],
          vocabularyId: d.asr.glossary?.vocabularyId ?? '',
        },
      },
      // knowledge lives in a separate file; main fills the real char count
      knowledge: { chars: 0 },
      ui: {
        // listed key-by-key: an old settings.json still carries retired
        // fields (paneSplit, answerOnly, opacity, earlyAnswer) through the
        // forward-compatible merge, and they must not ride onto the wire
        stealth: d.ui.stealth,
        hotkeyToggle: d.ui.hotkeyToggle,
        hotkeyShot: d.ui.hotkeyShot,
        // optional on disk (files written before the dual-screen answer key
        // existed) but always a string on the wire
        hotkeyAnswer: d.ui.hotkeyAnswer ?? defaultHotkeysForPlatform(process.platform).answer,
        hotkeyInteract: d.ui.hotkeyInteract ?? defaultHotkeysForPlatform(process.platform).interact,
        passThroughInStealth: d.ui.passThroughInStealth !== false,
        // clamped here so a hand-edited settings.json cannot produce a rail
        // that swallows the answer column
        railSplit: clampRailSplit(d.ui.railSplit),
        // ⑧ clamped on the wire for the same reason: a hand-edited file must
        // not be able to fade the overlay past the point it stays usable
        panelAlpha: clampPanelAlpha(d.ui.panelAlpha),
        // not stored: the platform decides whether the overlay can blend at all,
        // and the renderer removes the control when it cannot
        overlayAlpha: overlayAlphaSupported(process.platform),
        // optional on disk but always a boolean on the wire, so the renderer
        // needs no ?? dance before toggling the history list
        answerHistoryOpen: !!d.ui.answerHistoryOpen,
        fontScale: d.ui.fontScale,
        theme: d.ui.theme,
        lang: d.ui.lang ?? this.fallbackUiLang,
        // both are optional on disk (files written before Phase 4 lack them)
        // but always booleans on the wire, so the UI needs no ?? dance
        autoLaunch: !!d.ui.autoLaunch,
        displayBackend: d.ui.displayBackend ?? 'auto',
        trayNoticeShown: !!d.ui.trayNoticeShown,
      },
      audio: {
        themDeviceId: d.audio.themDeviceId,
        micEnabled: d.audio.micEnabled,
        micDeviceId: d.audio.micDeviceId,
        captureBackend: d.audio.captureBackend ?? 'webaudio',
      },
      // same placeholder-and-overwrite pattern as `knowledge` above: whether a
      // main-process loopback actually exists is a machine question, answered
      // by main.publicSettings() from the capture it constructed
      systemLoopback: { kind: 'none', available: false },
      rag: {
        enabled: d.rag?.enabled !== false,
        model: d.rag?.model ?? 'bge-m3',
        topK: d.rag?.topK ?? 5,
        minScore: d.rag?.minScore ?? 0.2,
        remoteHost: d.rag?.remoteHost ?? 'https://hf-mirror.com',
        kbIndex: d.rag?.kbIndex ?? '',
        tieredInjection: d.rag?.tieredInjection !== false,
      },
      webSearch: {
        enabled: !!d.webSearch?.enabled,
        providerId: d.webSearch?.providerId ?? DEFAULT_SEARCH_PROVIDER,
        apiKeySet: !!d.webSearch?.apiKeyEnc,
        apiKeyHint: d.webSearch?.apiKeyHint,
        maxResults: clampInt(d.webSearch?.maxResults, 1, 10, DEFAULT_SEARCH_MAX_RESULTS),
      },
      exam: {
        banks: d.exam?.banks ?? {},
        subMode: d.exam?.subMode ?? 'aptitude',
        persona: d.exam?.persona,
        bounds: d.exam?.bounds,
        preferOcr: d.exam?.preferOcr !== false,
        webFallback: !!d.exam?.webFallback,
        hotkeyOpen: d.exam?.hotkeyOpen ?? 'Control+Alt+B',
        hotkeyAsk: d.exam?.hotkeyAsk ?? 'Control+Alt+S',
      },
      companion: {
        enabled: !!d.companion?.enabled,
        // a 0/absent port would make the bind call throw inside the bridge and
        // the failure surfaces as "not running" with nothing to explain it
        port: clampInt(d.companion?.port, 1, 65535, 18765),
        pushExam: d.companion?.pushExam !== false,
        pushInterview: d.companion?.pushInterview !== false,
        pushTranscript: d.companion?.pushTranscript !== false,
        pushScreenshot: d.companion?.pushScreenshot !== false,
        useHttps: d.companion?.useHttps !== false,
        hotkeyToPhone: !!d.companion?.hotkeyToPhone,
        jpegQuality: clampInt(d.companion?.jpegQuality, 10, 100, 80),
        maxDim: clampInt(d.companion?.maxDim, 640, 4096, 1920),
        // ⑦ every grant defaults to on, and the item list is expanded key by
        // key so the settings draft never sees an undefined checkbox
        allowControl: d.companion?.allowControl !== false,
        allowItems: {
          richness: d.companion?.allowItems?.richness !== false,
          expertise: d.companion?.allowItems?.expertise !== false,
          capture: d.companion?.allowItems?.capture !== false,
          continuous: d.companion?.allowItems?.continuous !== false,
          ask: d.companion?.allowItems?.ask !== false,
          history: d.companion?.allowItems?.history !== false,
          examSubMode: d.companion?.allowItems?.examSubMode !== false,
          examCheck: d.companion?.allowItems?.examCheck !== false,
        },
      },
      update: {
        autoCheck: !!d.update?.autoCheck,
        apiBase: (d.update?.apiBase ?? '').trim(),
        autoUpdate: d.update?.autoUpdate === true,
      },
    };
  }

  getLlmApiKey(): string | undefined {
    if (!this.data.llm.apiKeyEnc) return undefined;
    try {
      return this.cipher.decrypt(this.data.llm.apiKeyEnc);
    } catch {
      return undefined;
    }
  }

  /** decrypted per-preset routing keys (upgrade P1); main-process only */
  getRouteKeys(): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {};
    for (const [presetId, slot] of Object.entries(this.data.llm.routeKeys ?? {})) {
      if (!slot.apiKeyEnc) continue;
      try {
        out[presetId] = this.cipher.decrypt(slot.apiKeyEnc);
      } catch {
        // an undecryptable slot (cipher change) behaves like "not set"
      }
    }
    return out;
  }

  getVisionApiKey(): string | undefined {
    if (!this.data.vision.apiKeyEnc) return undefined;
    try {
      return this.cipher.decrypt(this.data.vision.apiKeyEnc);
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve the vision slot, falling back to the text LLM where the user left
   * the field empty.
   *
   * Screenshot answering used to demand three hand-typed fields even when the
   * user's text provider also serves vision, so for almost everyone the flow
   * died at 「未配置视觉模型」. Now the endpoint and key are inherited and the
   * model name comes from that provider's vision preset in the catalog.
   *
   * A provider with no vision preset still yields `undefined` rather than a
   * guessed model — sending an image to a text-only endpoint fails deeper in
   * the stack with a worse message than being told to configure vision.
   *
   * The env var is the MyTool-style last resort, so a key already exported for
   * another tool does not have to be pasted again.
   */
  getVisionConfig():
    | { baseUrl: string; model: string; apiKey: string; proxyUrl?: string; inherited: boolean }
    | undefined {
    const v = this.data.vision;
    const l = this.data.llm;
    const ownBaseUrl = (v.baseUrl ?? '').trim();
    const baseUrl = ownBaseUrl || (l.baseUrl ?? '').trim();
    if (!baseUrl) return undefined;

    const ownModel = (v.model ?? '').trim();
    let model = ownModel;
    let proxyUrl = v.proxyUrl;
    if (!model) {
      // One model can do both jobs: if the text preset is declared to accept
      // images, reuse it verbatim (same endpoint, same key, same model).
      const textPreset = presetsForCapability('text-llm').find(
        (p) => p.visionCapable && p.model === (l.model ?? '').trim() && p.baseUrl === (l.baseUrl ?? '').trim(),
      );
      if (textPreset) {
        model = textPreset.model;
        proxyUrl = textPreset.defaultProxyUrl ?? v.proxyUrl;
      } else {
        // otherwise fall back to that provider's dedicated vision preset
        const providerId = ownBaseUrl
          ? providerIdForEndpoint(baseUrl, undefined, 'vision')
          : providerIdForEndpoint(l.baseUrl, l.model, 'text-llm');
        const preset = presetsForCapability('vision').find((p) => p.providerId === providerId);
        if (!preset) return undefined;
        model = preset.model;
        proxyUrl = preset.defaultProxyUrl;
      }
    }

    const envKey = (process.env.MEETINGASSISTANT_VISION_API_KEY ?? '').trim();
    const apiKey = this.getVisionApiKey() ?? (envKey || undefined) ?? this.getLlmApiKey();
    if (!model || !apiKey) return undefined;

    return {
      baseUrl,
      model,
      apiKey,
      ...(proxyUrl !== undefined ? { proxyUrl } : {}),
      // tells the UI it is riding on the text provider, so "I never set this
      // up" is answerable without reading the code
      inherited: !ownBaseUrl || !ownModel,
    };
  }

  getCloudAsrApiKey(): string | undefined {
    const enc = this.data.asr.cloud?.apiKeyEnc;
    if (!enc) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }

  getRealtimeAsrApiKey(): string | undefined {
    const enc = this.data.asr.realtime?.apiKeyEnc;
    if (!enc) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }

  /** the web-search key (KB-miss fallback); undefined = search never enabled */
  getWebSearchApiKey(): string | undefined {
    const enc = this.data.webSearch?.apiKeyEnc;
    if (!enc) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }

  /** the stored key behind one slot — used by 「用已保存的 Key 重新测试」 */
  getApiKeyForSlot(slot: ProviderSlot): string | undefined {
    switch (slot) {
      case 'llm':
        return this.getLlmApiKey();
      case 'vision':
        return this.getVisionApiKey();
      case 'asr-cloud':
        return this.getCloudAsrApiKey();
      case 'asr-realtime':
        return this.getRealtimeAsrApiKey();
    }
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}
