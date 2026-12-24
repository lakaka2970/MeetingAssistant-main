import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { AnswerStylePopover, type AnswerStylePick } from './prompt/AnswerStylePopover';
import { PanelAlphaPopover } from './PanelAlphaPopover';
import type { AnswerExpertise, AnswerRichness } from '../../shared/answerStyle';
import type { AnswerPersona } from '../../shared/personas';

import { SafeSelect } from './SafeSelect';
type IconName = 'bolt' | 'eye' | 'mic' | 'shield' | 'book' | 'gear' | 'dots' | 'cursor';

/**
 * Crisp stroke SVG icons instead of emoji. On Windows emoji fallback rendered
 * 🎚 as a near-invisible hairline and 📚 as a muddy colour square.
 */
function Icon({ name }: { name: IconName }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'bolt' && <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />}
      {name === 'eye' && (
        <>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
      {name === 'mic' && (
        <>
          <rect x="9" y="2" width="6" height="11" rx="3" />
          <path d="M5.5 10.5a6.5 6.5 0 0013 0" />
          <line x1="12" y1="17" x2="12" y2="21" />
          <line x1="8.5" y1="21" x2="15.5" y2="21" />
        </>
      )}
      {name === 'shield' && <path d="M12 3l7.5 3v5.5c0 4.5-3.2 7.8-7.5 9.5-4.3-1.7-7.5-5-7.5-9.5V6L12 3z" />}
      {name === 'cursor' && <path d="M5 3l14 8-6 2-4 6L5 3z" />}
      {name === 'book' && (
        <>
          <path d="M4 19.5A2.5 2.5 0 016.5 17H20V4H6.5A2.5 2.5 0 004 6.5v13z" />
          <path d="M4 19.5A2.5 2.5 0 006.5 22H20v-5" />
        </>
      )}
      {name === 'gear' && (
        <>
          <circle cx="12" cy="12" r="3.2" />
          <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
        </>
      )}
      {name === 'dots' && (
        <>
          <circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none" />
        </>
      )}
    </svg>
  );
}

/**
 * The window bar, grouped by what the user actually does mid-session:
 * core capture controls on the left, five high-frequency icon toggles, then
 * 知识库/设置/… and the window buttons. Low-frequency entries (HUD、做题、
 * 诊断、帮助、向导) fold into the overflow menu so the bar stays one line
 * even in a narrow window. Every toggle keeps its full tooltip — the icon
 * only replaces the label, never the explanation.
 */
export function TitleBar({
  capturing,
  asrReady,
  captureKind,
  mics,
  themDeviceId,
  micDeviceId,
  micActive,
  continuous,
  visionOn,
  answerLangEn,
  stealth,
  contentProtected,
  passThrough,
  onTogglePassThrough,
  showHud,
  dual,
  phonesOnline,
  answerStyle,
  onStartStop,
  onSelectThem,
  onSelectMic,
  onToggleContinuous,
  onToggleModel,
  onToggleAnswerLang,
  onToggleMic,
  onSwitchMode,
  onToggleStealth,
  onToggleHud,
  onOpenExam,
  onOpenKnowledge,
  onOpenSettings,
  onOpenDiagnostics,
  onOpenHelp,
  onRerunWizard,
  onHide,
  onQuit,
  onPickAnswerStyle,
  onManagePersonas,
  panelAlpha,
  overlayAlpha,
  onLivePanelAlpha,
  onCommitPanelAlpha,
}: {
  capturing: boolean;
  asrReady: boolean;
  captureKind: 'loopback' | 'input';
  mics: { deviceId: string; label: string }[];
  themDeviceId: string;
  micDeviceId: string;
  micActive: boolean;
  continuous: boolean;
  visionOn: boolean;
  answerLangEn: boolean;
  stealth: boolean;
  /** effective content protection (stealth OR capturing) */
  contentProtected: boolean;
  /** whether mouse currently passes through to underlying windows */
  passThrough: boolean;
  onTogglePassThrough: () => void;
  showHud: boolean;
  dual: boolean;
  phonesOnline: number;
  onStartStop: () => void;
  onSelectThem: (id: string) => void;
  onSelectMic: (id: string) => void;
  onToggleContinuous: () => void;
  onToggleModel: () => void;
  onToggleAnswerLang: () => void;
  onToggleMic: () => void;
  onSwitchMode: (dual: boolean) => void;
  onToggleStealth: () => void;
  onToggleHud: () => void;
  onOpenExam: () => void;
  onOpenKnowledge: () => void;
  onOpenSettings: () => void;
  onOpenDiagnostics: () => void;
  onOpenHelp: () => void;
  onRerunWizard: () => void;
  onHide: () => void;
  onQuit: () => void;
  /** 🎚 popover: the current 回答风格 layers + the persona library to pick from */
  answerStyle: {
    richness: AnswerRichness;
    expertise: AnswerExpertise;
    personas: AnswerPersona[];
    activePersonaId: string;
  };
  onPickAnswerStyle: (pick: AnswerStylePick) => void;
  onManagePersonas: () => void;
  /** ⑧  popover: current backdrop multiplier + live preview / persist hooks */
  panelAlpha: number;
  /** false on Linux, where the window is opaque and the control would be a lie */
  overlayAlpha: boolean;
  onLivePanelAlpha: (v: number) => void;
  onCommitPanelAlpha: (v: number) => void;
}) {
  const t = useT();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const off = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    // pointerdown fires before a click on a menu button would be lost — the
    // items below close the menu themselves
    document.addEventListener('pointerdown', off);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', off);
      document.removeEventListener('keydown', esc);
    };
  }, [menuOpen]);

  const icon = (label: ReactNode, tip: string, onClick: () => void, on = false, live = false) => (
    <button
      className={`btn btn-icon${on ? ' btn-on' : ''}${live ? ' btn-live' : ''}`}
      onClick={onClick}
      title={tip}
      aria-label={tip}
    >
      {label}
    </button>
  );

  const item = (label: string, onClick: () => void, active = false) => (
    <button
      className={`tb-menu-item${active ? ' tb-menu-item-on' : ''}`}
      onClick={() => {
        setMenuOpen(false);
        onClick();
      }}
    >
      {label}
    </button>
  );

  return (
    <header className="titlebar">
      <span className="brand">MeetingAssistant</span>
      <div className="titlebar-actions">
        <button
          className={capturing ? 'btn btn-live' : 'btn btn-primary'}
          onClick={onStartStop}
          disabled={!asrReady}
          title={
            captureKind === 'loopback'
              ? capturing
                ? t.titlebar.stopTitle
                : t.titlebar.startTitle
              : capturing
                ? t.titlebar.stopInputTitle
                : t.titlebar.startInputTitle
          }
        >
          {capturing ? t.titlebar.stop : t.titlebar.start}
        </button>
        {captureKind === 'input' && mics.length > 0 && (
          <SafeSelect
            className="mic-select"
            value={themDeviceId}
            onChange={(e) => onSelectThem(e.target.value)}
            title={t.titlebar.themDeviceTitle}
          >
            <option value="">{t.titlebar.themDeviceDefault}</option>
            {mics.map((m) => (
              <option key={m.deviceId} value={m.deviceId}>
                {(m.label || t.titlebar.themDeviceDefault).slice(0, 14)}
              </option>
            ))}
          </SafeSelect>
        )}
        {/* 单屏 / 双屏 — the one control that changes what the whole app is
            for, so it lives in the bar rather than in 设置. The trailing
            count is how many phones are actually receiving right now. */}
        <div className="mode-seg" title={t.titlebar.modeTitle}>
          <button className={dual ? '' : 'on'} onClick={() => onSwitchMode(false)}>
            {t.titlebar.modeSingle}
          </button>
          <button className={dual ? 'on' : ''} onClick={() => onSwitchMode(true)}>
            {t.titlebar.modeDual}
            {dual && phonesOnline > 0 ? ` ·${phonesOnline}` : ''}
          </button>
        </div>

        {icon(<Icon name="bolt" />, t.titlebar.continuousTitle, onToggleContinuous, continuous)}
        {icon(<Icon name="eye" />, t.titlebar.modelTitle, onToggleModel, visionOn)}
        <button
          className="btn btn-icon"
          onClick={onToggleAnswerLang}
          title={t.titlebar.answerLangTitle}
          aria-label={t.titlebar.answerLangTitle}
        >
          {answerLangEn ? 'EN' : '中'}
        </button>
        {icon(<Icon name="mic" />, t.titlebar.micTitle, onToggleMic, false, micActive)}
        {micActive && mics.length > 0 && (
          <SafeSelect
            className="mic-select"
            value={micDeviceId}
            onChange={(e) => onSelectMic(e.target.value)}
            title={t.titlebar.micDeviceTitle}
          >
            <option value="">{t.titlebar.micDefault}</option>
            {mics.map((m) => (
              <option key={m.deviceId} value={m.deviceId}>
                {(m.label || t.titlebar.micDefault).slice(0, 10)}
              </option>
            ))}
          </SafeSelect>
        )}
        {icon(
          <Icon name="shield" />,
          window.mc.platform === 'darwin'
            ? t.titlebar.stealthMacTitle
            : window.mc.platform === 'linux'
              ? t.titlebar.stealthLinuxTitle
              : t.titlebar.stealthTitle,
          onToggleStealth,
          stealth,
        )}
        {contentProtected && (
          <button
            type="button"
            className={'btn btn-icon' + (passThrough ? ' btn-on' : '')}
            title={
              passThrough
                ? t.titlebar.passThroughActiveTitle
                : t.titlebar.passThroughInteractTitle
            }
            aria-label={t.titlebar.passThroughActiveTitle}
            onClick={onTogglePassThrough}
          >
            <Icon name="cursor" />
          </button>
        )}

        {/* 🎚 回答风格 — mid-meeting knobs for length / register / persona */}
        <AnswerStylePopover
          richness={answerStyle.richness}
          expertise={answerStyle.expertise}
          personas={answerStyle.personas}
          activePersonaId={answerStyle.activePersonaId}
          onPick={onPickAnswerStyle}
          onManagePersonas={onManagePersonas}
        />
        {/* ◐ 面板透明度 — fade the overlay back into the shared screen. Hidden
            where the window cannot blend, so no control is left inert. */}
        {overlayAlpha && (
          <PanelAlphaPopover
            alpha={panelAlpha}
            onLive={onLivePanelAlpha}
            onCommit={onCommitPanelAlpha}
          />
        )}
        {icon(<Icon name="book" />, t.knowledge.title, onOpenKnowledge)}
        {icon(<Icon name="gear" />, t.titlebar.settingsTitle, onOpenSettings)}
        <div className="tb-menu-wrap" ref={menuRef}>
          {icon(<Icon name="dots" />, t.titlebar.moreTitle, () => setMenuOpen((v) => !v), menuOpen)}
          {menuOpen && (
            <div className="tb-menu" role="menu">
              {item(`${t.titlebar.hudTitle} · ${showHud ? 'ON' : 'OFF'}`, onToggleHud, showHud)}
              {item(t.titlebar.exam, onOpenExam)}
              {item(t.diagnostics.title, onOpenDiagnostics)}
              {item(t.help.title, onOpenHelp)}
              {item(t.settings.rerunWizard, onRerunWizard)}
              <div className="tb-sep" />
              {item(t.titlebar.quitTitle, onQuit)}
            </div>
          )}
        </div>
        <div className="win-controls">
          <button className="btn btn-icon" onClick={onHide} title={t.titlebar.hideTitle} aria-label={t.titlebar.hideTitle}>
            —
          </button>
          {/* ✕ used to quit the whole app mid-interview; window ✕ now hides
              like other desktop apps, with full quit in the ⋯ menu */}
          <button
            className="btn btn-icon btn-close"
            onClick={onHide}
            title={t.titlebar.closeHidesTitle}
            aria-label={t.titlebar.closeHidesTitle}
          >
            ✕
          </button>
        </div>
      </div>
    </header>
  );
}
