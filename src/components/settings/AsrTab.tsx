import { LOCAL_REALTIME_MODELS } from '../../../shared/providerCatalog';
import type { AsrLanguage } from '../../../shared/protocol';
import { type AsrBackend, type SettingsDraft } from './useSettingsDraft';

import { SafeSelect } from '../SafeSelect';
/** everything about turning speech into text: backend, its models/keys, language */
export function AsrTab({ d }: { d: SettingsDraft }) {
  const t = d.t;
  return (
    <>
      {window.mc.platform === 'darwin' && (
        <div className="settings-hint">{t.settings.macAudioHint}</div>
      )}
      {window.mc.platform === 'linux' && (
        <div className="settings-hint">{t.settings.linuxAudioHint}</div>
      )}
      <div className="settings-row">
        <label>{t.settings.asrBackend}</label>
        <SafeSelect
          value={d.asrBackend}
          onChange={(e) => d.setAsrBackend(e.target.value as AsrBackend)}
        >
          <optgroup label={t.settings.asrLocalGroup}>
            <option value="local-realtime">{t.settings.asrLocalRealtime}</option>
            <option value="local">{t.settings.asrLocalWhisper}</option>
          </optgroup>
          <optgroup label={t.settings.asrCloudGroup}>
            <option value="cloud-realtime">{t.settings.asrCloudRealtime}</option>
            <option value="cloud">{t.settings.asrCloudSeg}</option>
          </optgroup>
        </SafeSelect>
      </div>
      {d.asrBackend === 'local-realtime' && (
        <div className="settings-row">
          <label>{t.settings.localRtModel}</label>
          <SafeSelect value={d.rtLocalModel} onChange={(e) => d.setRtLocalModel(e.target.value)}>
            {LOCAL_REALTIME_MODELS.map((m) => (
              <option key={m.value} value={m.value}>
                {t.uiLang === 'zh' ? m.nameZh : m.nameEn}
              </option>
            ))}
          </SafeSelect>
        </div>
      )}
      {d.asrBackend === 'local' && (
        <>
          <div className="settings-row">
            <label>{t.settings.strategyLabel}</label>
            <SafeSelect
              value={d.strategy}
              onChange={(e) => d.setStrategy(e.target.value as typeof d.strategy)}
            >
              <option value="accuracy">{t.settings.strategyAccuracy}</option>
              <option value="balanced">{t.settings.strategyBalanced}</option>
              <option value="latency">{t.settings.strategyLatency}</option>
            </SafeSelect>
          </div>
          <div className="settings-row">
            <label>{t.settings.moonshineLabel}</label>
            <SafeSelect
              value={d.moonshine ? 'on' : 'off'}
              onChange={(e) => d.setMoonshine(e.target.value === 'on')}
            >
              <option value="off">{t.settings.autoLaunchOff}</option>
              <option value="on">{t.settings.autoLaunchOn}</option>
            </SafeSelect>
            <span className="settings-inline-hint">{t.settings.moonshineHint}</span>
          </div>
        </>
      )}
      {(d.asrBackend === 'local-realtime' || d.asrBackend === 'cloud-realtime') && (
        <>
          <div className="settings-row">
            <label>{t.settings.streamModeLabel}</label>
            <SafeSelect
              value={d.streamMode}
              onChange={(e) => d.setStreamMode(e.target.value as typeof d.streamMode)}
            >
              <option value="per-utterance">{t.settings.streamModePerUtterance}</option>
              <option value="persistent">{t.settings.streamModePersistent}</option>
            </SafeSelect>
            <span className="settings-inline-hint">{t.settings.streamModeHint}</span>
          </div>
          <div className="settings-row">
            <label>{t.settings.glossaryLabel}</label>
            <SafeSelect
              value={d.glossaryOn ? 'on' : 'off'}
              onChange={(e) => d.setGlossaryOn(e.target.value === 'on')}
            >
              <option value="on">{t.settings.autoLaunchOn}</option>
              <option value="off">{t.settings.autoLaunchOff}</option>
            </SafeSelect>
            <span className="settings-inline-hint">{t.settings.glossaryHint}</span>
          </div>
          {d.glossaryOn && (
            <div className="settings-row">
              <label>{t.settings.glossaryManual}</label>
              <input
                type="text"
                value={d.glossaryManual}
                onChange={(e) => d.setGlossaryManual(e.target.value)}
                placeholder={t.settings.glossaryManualPlaceholder}
              />
            </div>
          )}
        </>
      )}
      {d.asrBackend === 'cloud-realtime' && (
        <>
          <div className="settings-row">
            <label>{t.settings.providerPreset}</label>
            {d.providerSelect('asr-realtime', d.rtBaseUrl, d.rtModel, (p) => {
              d.setRtBaseUrl(p.baseUrl);
              d.setRtModel(p.model);
            })}
          </div>
          {d.keyRow(t.settings.rtApiKey, d.rtKey, 'asr-realtime', d.rtTarget())}
        </>
      )}
      {d.asrBackend === 'cloud' && (
        <>
          <div className="settings-row">
            <label>{t.settings.providerPreset}</label>
            {d.providerSelect('asr-segment', d.cloudBaseUrl, d.cloudModel, (p) => {
              d.setCloudBaseUrl(p.baseUrl);
              d.setCloudModel(p.model);
            })}
          </div>
          {d.keyRow(t.settings.cloudApiKey, d.cloudKey, 'asr-cloud', d.cloudTarget())}
        </>
      )}
      {/* Both transcript corrections run on the worker/main output of EVERY ASR
          backend (incl. cloud-realtime), so they must stay outside the
          local-only conditional above and live together on this tab. */}
      <div className="settings-row">
        <label>{t.settings.localCorrectionLabel}</label>
        <SafeSelect
          value={d.localCorrection}
          onChange={(e) => d.setLocalCorrection(e.target.value as typeof d.localCorrection)}
        >
          <option value="off">{t.settings.localCorrectionOff}</option>
          <option value="dry-run">{t.settings.localCorrectionDryRun}</option>
          <option value="on">{t.settings.localCorrectionOn}</option>
        </SafeSelect>
        <span className="settings-inline-hint">{t.settings.localCorrectionHint}</span>
      </div>
      <div className="settings-row">
        <label>
          <input
            type="checkbox"
            checked={d.asyncCorrection}
            onChange={(e) => d.setAsyncCorrection(e.target.checked)}
          />{' '}
          {t.settings.asyncCorrection}
        </label>
        <span className="settings-inline-hint">{t.settings.asyncCorrectionHint}</span>
      </div>

      <div className="settings-row">
        <label>{t.settings.asrLanguage}</label>
        <SafeSelect value={d.language} onChange={(e) => d.setLanguage(e.target.value as AsrLanguage)}>
          <option value="auto">{t.settings.asrLangAuto}</option>
          <option value="chinese">{t.settings.asrLangZh}</option>
          <option value="english">{t.settings.asrLangEn}</option>
        </SafeSelect>
      </div>

      <details className="settings-advanced">
        <summary>{t.settings.advancedSection}</summary>
        <div className="settings-row">
          <label>{t.settings.rtBaseUrl}</label>
          <input
            value={d.rtBaseUrl}
            onChange={(e) => d.setRtBaseUrl(e.target.value)}
            spellCheck={false}
          />
        </div>
        <div className="settings-row">
          <label>{t.settings.rtModel}</label>
          <input
            value={d.rtModel}
            onChange={(e) => d.setRtModel(e.target.value)}
            spellCheck={false}
          />
        </div>
        <div className="settings-row">
          <label>{t.settings.cloudBaseUrl}</label>
          <input
            value={d.cloudBaseUrl}
            onChange={(e) => d.setCloudBaseUrl(e.target.value)}
            spellCheck={false}
          />
        </div>
        <div className="settings-row">
          <label>{t.settings.cloudModel}</label>
          <input
            value={d.cloudModel}
            onChange={(e) => d.setCloudModel(e.target.value)}
            spellCheck={false}
          />
        </div>
      </details>
    </>
  );
}
