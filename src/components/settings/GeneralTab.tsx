import type { FontScale, ThemeMode, UpdaterView, UiLang } from '../../../shared/protocol';
import { PANEL_ALPHA_MAX, PANEL_ALPHA_MIN } from '../../../shared/protocol';
import type { SettingsDraft } from './useSettingsDraft';

import { SafeSelect } from '../SafeSelect';
/** everything that is not a model: appearance, hotkeys, audio, companion, help */
const WHY_FALLBACK = {
  portable: 'whyPortable',
  dev: 'whyDev',
  appimage: 'whyAppImage',
  deb: 'whyDeb',
  unsupported: 'whyOther',
} as const;

export function GeneralTab({
  d,
  overlayAlpha,
  updater,
  onRerunWizard,
  onOpenDiagnostics,
  onOpenHelp,
  onOpenPersonas,
  onOpenPrompt,
}: {
  d: SettingsDraft;
  /** false on Linux, where the overlay window is opaque by construction */
  overlayAlpha: boolean;
  /** what this machine can do about installing an update, from main's gate */
  updater?: UpdaterView;
  onRerunWizard?: () => void;
  onOpenDiagnostics?: () => void;
  onOpenHelp?: () => void;
  /** v1.0.1 A5 entries into the prompt lab, rendered by SettingsPanel */
  onOpenPersonas?: () => void;
  onOpenPrompt?: () => void;
}) {
  const t = d.t;
  const deviceOptions = (
    <>
      <option value="">{t.settings.deviceDefault}</option>
      {d.devices.map((dev) => (
        <option key={dev.deviceId} value={dev.deviceId}>
          {dev.label || dev.deviceId}
        </option>
      ))}
    </>
  );
  return (
    <>
      <div className="settings-row">
        <label>{t.settings.uiLang}</label>
        <SafeSelect value={d.uiLang} onChange={(e) => d.setUiLang(e.target.value as UiLang)}>
          <option value="zh">中文</option>
          <option value="en">English</option>
        </SafeSelect>
      </div>
      <div className="settings-row">
        <label>{t.settings.theme}</label>
        <SafeSelect value={d.theme} onChange={(e) => d.setTheme(e.target.value as ThemeMode)}>
          <option value="dark">{t.settings.themeDark}</option>
          <option value="light">{t.settings.themeLight}</option>
          <option value="system">{t.settings.themeSystem}</option>
        </SafeSelect>
      </div>
      <div className="settings-row">
        <label>{t.settings.fontScaleLabel}</label>
        <SafeSelect value={d.fontScale} onChange={(e) => d.setFontScale(e.target.value as FontScale)}>
          <option value="small">{t.settings.fontSmall}</option>
          <option value="medium">{t.settings.fontMedium}</option>
          <option value="large">{t.settings.fontLarge}</option>
        </SafeSelect>
      </div>

      {overlayAlpha && (
        <div className="settings-row">
          <label>{t.settings.panelAlphaLabel}</label>
          <span className="alpha-row">
            <input
              className="alpha-range"
              type="range"
              min={PANEL_ALPHA_MIN * 100}
              max={PANEL_ALPHA_MAX * 100}
              step={1}
              value={Math.round(d.panelAlpha * 100)}
              onChange={(e) => d.setPanelAlpha(Number(e.target.value) / 100)}
            />
            <span className="alpha-value">{Math.round(d.panelAlpha * 100)}%</span>
          </span>
        </div>
      )}
      <div className="settings-row">
        <label>{t.settings.autoLaunch}</label>
        <SafeSelect
          value={d.autoLaunch ? 'on' : 'off'}
          onChange={(e) => d.setAutoLaunch(e.target.value === 'on')}
        >
          <option value="off">{t.settings.autoLaunchOff}</option>
          <option value="on">{t.settings.autoLaunchOn}</option>
        </SafeSelect>
        <span className="settings-inline-hint">{t.settings.autoLaunchHint}</span>
      </div>

      <div className="settings-row">
        <label>{t.settings.hotkeyToggle}</label>
        <input value={d.hotkey} onChange={(e) => d.setHotkey(e.target.value)} spellCheck={false} />
      </div>
      <div className="settings-row">
        <label>{t.settings.hotkeyShot}</label>
        <input
          value={d.hotkeyShot}
          onChange={(e) => d.setHotkeyShot(e.target.value)}
          spellCheck={false}
        />
      </div>
      <div className="settings-row">
        <label>{t.settings.hotkeyAnswer}</label>
        <input
          value={d.hotkeyAnswer}
          onChange={(e) => d.setHotkeyAnswer(e.target.value)}
          spellCheck={false}
        />
      </div>
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={d.passThroughInStealth}
            onChange={(e) => d.setPassThroughInStealth(e.target.checked)}
          />{' '}
          {t.settings.passThroughInStealth}
        </label>
        <span className="settings-inline-hint">{t.settings.passThroughHint}</span>
      </div>
      <div className="settings-row">
        <label>{t.settings.hotkeyInteract}</label>
        <input
          value={d.hotkeyInteract}
          onChange={(e) => d.setHotkeyInteract(e.target.value)}
          spellCheck={false}
        />
      </div>
      {d.hotkeyError && (
        <div className="settings-warn">{t.settings.hotkeyInvalid(d.hotkeyError)}</div>
      )}

      <div className="settings-section">{t.settings.answerTriggerSection}</div>
      {/* answers early and retracts the request if the interviewer keeps talking */}
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={d.speculativeAsk}
            onChange={(e) => d.setSpeculativeAsk(e.target.checked)}
          />{' '}
          {t.settings.speculativeAsk}
        </label>
        <span className="settings-inline-hint">{t.settings.speculativeAskHint}</span>
      </div>

      <div className="settings-section">{t.settings.examSection}</div>
      <div className="settings-hint">{t.settings.examHint}</div>
      <div className="settings-row">
        <label>{t.settings.hotkeyExamOpen}</label>
        <input
          value={d.examHotkeyOpen}
          onChange={(e) => d.setExamHotkeyOpen(e.target.value)}
          spellCheck={false}
        />
      </div>
      <div className="settings-row">
        <label>{t.settings.hotkeyExamAsk}</label>
        <input
          value={d.examHotkeyAsk}
          onChange={(e) => d.setExamHotkeyAsk(e.target.value)}
          spellCheck={false}
        />
      </div>
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={d.examPreferOcr}
            onChange={(e) => d.setExamPreferOcr(e.target.checked)}
          />{' '}
          {t.settings.examPreferOcr}
        </label>
        <span className="settings-inline-hint">{t.settings.examPreferOcrHint}</span>
      </div>
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={d.examWebFallback}
            onChange={(e) => d.setExamWebFallback(e.target.checked)}
          />{' '}
          {t.settings.examWebFallback}
        </label>
      </div>

      {/* Wayland offers no global-shortcut grab, so this pick decides whether
          the hotkeys that un-hide the window work at all */}
      {window.mc.platform === 'linux' && (
        <div className="settings-row">
          <label>{t.settings.displayBackendLabel}</label>
          <SafeSelect
            value={d.displayBackend}
            onChange={(e) =>
              d.setDisplayBackend(e.target.value as 'auto' | 'wayland' | 'x11')
            }
          >
            <option value="x11">{t.settings.displayBackendX11}</option>
            <option value="wayland">{t.settings.displayBackendWayland}</option>
            <option value="auto">{t.settings.displayBackendAuto}</option>
          </SafeSelect>
          <span className="settings-inline-hint">
            {t.settings.displayBackendHint}（{t.settings.displayBackendRestart}）
          </span>
        </div>
      )}

      <div className="settings-section">{t.settings.audioSection}</div>
      {d.systemLoopback.available && (
        <div className="settings-row">
          <label>{t.settings.captureBackendLabel}</label>
          <SafeSelect
            value={d.captureBackend}
            onChange={(e) => d.setCaptureBackend(e.target.value as 'webaudio' | 'native')}
          >
            <option value="webaudio">{t.settings.captureWebAudio}</option>
            <option value="native">
              {d.systemLoopback.kind === 'pipewire'
                ? t.settings.capturePipewire
                : t.settings.captureNative}
            </option>
          </SafeSelect>
          <span className="settings-inline-hint">
            {d.systemLoopback.kind === 'pipewire'
              ? t.settings.capturePipewireHint
              : t.settings.captureBackendHint}
          </span>
        </div>
      )}
      {/* Linux taps a system OUTPUT, which enumerateDevices() never lists —
          Chromium hides sink monitors from getUserMedia here */}
      {d.systemLoopback.kind === 'pipewire' && d.captureBackend === 'native' ? (
        <div className="settings-row">
          <label>{t.settings.themDeviceLinux}</label>
          <SafeSelect value={d.themDeviceId} onChange={(e) => d.setThemDeviceId(e.target.value)}>
            <option value="">{t.settings.themSinkDefault}</option>
            {d.loopbackSinks.map((sink) => (
              <option key={sink.deviceId} value={sink.deviceId}>
                {sink.label || sink.deviceId}
              </option>
            ))}
          </SafeSelect>
          <span className="settings-inline-hint">{t.settings.linuxAudioHint}</span>
        </div>
      ) : (
        <div className="settings-row">
          <label>{t.settings.themDevice}</label>
          <SafeSelect value={d.themDeviceId} onChange={(e) => d.setThemDeviceId(e.target.value)}>
            {deviceOptions}
          </SafeSelect>
        </div>
      )}
      <div className="settings-row">
        <label>{t.settings.micDevice}</label>
        <SafeSelect value={d.micDeviceId} onChange={(e) => d.setMicDeviceId(e.target.value)}>
          {deviceOptions}
        </SafeSelect>
        <span className="settings-inline-hint">{t.settings.deviceNote}</span>
      </div>

      <div className="settings-section">{t.settings.companionSection}</div>
      <div className="settings-hint">{t.settings.companionHint}</div>
      <div className="settings-row">
        <label>
          <input type="checkbox" checked={d.cOn} onChange={(e) => d.setCOn(e.target.checked)} />{' '}
          {t.settings.companionEnable}
        </label>
      </div>
      {d.cOn && (
        <>
          <div className="settings-row">
            <label>
              <input
                type="checkbox"
                checked={d.cHttps}
                onChange={(e) => d.setCHttps(e.target.checked)}
              />{' '}
              {t.settings.companionHttps}
            </label>
            <span className="settings-inline-hint">{t.settings.companionHttpsHint}</span>
          </div>
          <div className="settings-row">
            <label>
              <input
                type="checkbox"
                checked={d.cTranscript}
                onChange={(e) => d.setCTranscript(e.target.checked)}
              />{' '}
              {t.settings.companionPushTranscript}
            </label>
            <label>
              <input
                type="checkbox"
                checked={d.cAnswers}
                onChange={(e) => d.setCAnswers(e.target.checked)}
              />{' '}
              {t.settings.companionPushAnswers}
            </label>
            <label>
              <input
                type="checkbox"
                checked={d.cShot}
                onChange={(e) => d.setCShot(e.target.checked)}
              />{' '}
              {t.settings.companionPushShot}
            </label>
            <span className="settings-inline-hint">{t.settings.companionPush}</span>
          </div>
          <div className="settings-row">
            <label>
              <input
                type="checkbox"
                checked={d.cPhoneOnly}
                onChange={(e) => d.setCPhoneOnly(e.target.checked)}
              />{' '}
              {t.settings.companionPhoneOnly}
            </label>
            <span className="settings-inline-hint">{t.settings.companionPhoneOnlyHint}</span>
          </div>
          <div className="settings-row">
            <label>
              <input
                type="checkbox"
                checked={d.cControl}
                onChange={(e) => d.setCControl(e.target.checked)}
              />{' '}
              {t.settings.companionControl}
            </label>
            <span className="settings-inline-hint">{t.settings.companionControlHint}</span>
          </div>
          {d.cControl && (
            <>
              <div className="settings-row">
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.richness}
                    onChange={(e) => d.setCtlItem('richness', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlRichness}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.expertise}
                    onChange={(e) => d.setCtlItem('expertise', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlExpertise}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.continuous}
                    onChange={(e) => d.setCtlItem('continuous', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlContinuous}
                </label>
              </div>
              <div className="settings-row">
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.capture}
                    onChange={(e) => d.setCtlItem('capture', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlCapture}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.ask}
                    onChange={(e) => d.setCtlItem('ask', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlAsk}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.history}
                    onChange={(e) => d.setCtlItem('history', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlHistory}
                </label>
              </div>
              <div className="settings-row">
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.examSubMode}
                    onChange={(e) => d.setCtlItem('examSubMode', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlExamSubMode}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={d.cCtlItems.examCheck}
                    onChange={(e) => d.setCtlItem('examCheck', e.target.checked)}
                  />{' '}
                  {t.settings.companionCtlExamCheck}
                </label>
                <span className="settings-inline-hint">{t.settings.companionCtlItemsHint}</span>
              </div>
            </>
          )}
          {d.cState && !d.cState.running && (
            <div className="settings-warn">
              {t.settings.companionNotRunning}
              {d.cState.error ? ` — ${d.cState.error}` : ''}
            </div>
          )}
          {/* The address, QR, pairing code and device list deliberately do NOT
              live here. This panel is a scroll pane at the end of the app, and
              the one thing you must do with that information is point a phone
              camera at it — so it got its own window, raised by the 双屏 switch
              in the title bar. A row here only has to get you there. */}
          <div className="settings-row">
            <button className="btn btn-sm" onClick={() => void window.mc.openConnect()}>
              {t.settings.companionOpen}
            </button>
            <span className="settings-inline-hint">
              {d.cState?.running
                ? `${d.cState.url} · ${t.settings.companionDevices} ${
                    d.cState.devices.filter((x) => x.online).length
                  }/${d.cState.devices.length}`
                : t.settings.companionOpenHint}
            </span>
          </div>
          <div className="settings-row">
            <label>{t.settings.companionPort}</label>
            <input
              type="number"
              min={1}
              max={65535}
              style={{ width: 90 }}
              value={d.cPort}
              onChange={(e) => d.setCPort(e.target.value)}
            />
            <span className="settings-inline-hint">{t.settings.companionPortHint}</span>
          </div>
        </>
      )}

      <div className="settings-section">{t.settings.advancedSection}</div>
      <div className="settings-hint">{t.settings.advancedHint}</div>
      {onOpenPersonas && (
        <div className="settings-row">
          <button className="btn" onClick={onOpenPersonas}>
            {t.promptLab.personaEntry}
          </button>
          <span className="settings-inline-hint">{t.promptLab.personaEntryHint}</span>
        </div>
      )}
      {onOpenPrompt && (
        <div className="settings-row">
          <button className="btn" onClick={onOpenPrompt}>
            {t.promptLab.promptEntry}
          </button>
          <span className="settings-inline-hint">{t.promptLab.promptEntryHint}</span>
        </div>
      )}
      {onOpenDiagnostics && (
        <div className="settings-row">
          <button className="btn" onClick={onOpenDiagnostics}>
            {t.diagnostics.title}
          </button>
          <span className="settings-inline-hint">{t.diagnostics.intro}</span>
        </div>
      )}

      <div className="settings-hint">{t.settings.otherHint}</div>
      {onOpenHelp && (
        <div className="settings-row">
          <button className="btn" onClick={onOpenHelp}>
            {t.help.title}
          </button>
          <span className="settings-inline-hint">{t.settings.helpHint}</span>
        </div>
      )}
      {onRerunWizard && (
        <div className="settings-row">
          <button className="btn" onClick={onRerunWizard}>
            {t.settings.rerunWizard}
          </button>
          <span className="settings-inline-hint">{t.settings.rerunWizardHint}</span>
        </div>
      )}

      <div className="settings-section">{t.settings.updateSection}</div>
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={d.uAuto}
            onChange={(e) => d.setUAuto(e.target.checked)}
          />{' '}
          {t.settings.updateAuto}
        </label>
        <span className="settings-inline-hint">{t.settings.updateAutoHint}</span>
      </div>
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={d.uInstall}
            onChange={(e) => d.setUInstall(e.target.checked)}
          />{' '}
          {t.settings.updateInstall}
        </label>
        <span className="settings-inline-hint">{t.settings.updateInstallHint}</span>
      </div>
      {d.uInstall && updater && !updater.allowed && updater.reason !== 'off' && (
        // the switch is on and this machine still cannot install: say which of
        // the two it is, instead of leaving a box that never does anything
        <div className="settings-row">
          <span className="settings-inline-hint">
            {t.updater.notAvailable(t.updater[WHY_FALLBACK[updater.reason ?? 'unsupported']])}
          </span>
        </div>
      )}
      <div className="settings-row">
        <label>{t.settings.updateMirror}</label>
        <input
          type="text"
          value={d.uBase}
          onChange={(e) => d.setUBase(e.target.value)}
          placeholder="https://api.github.com"
        />
        <span className="settings-inline-hint">{t.settings.updateMirrorHint}</span>
      </div>
    </>
  );
}
