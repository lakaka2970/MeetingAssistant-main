/**
 * The speculative-ask counters must reach the support report, because the
 * switch's acceptance gate is a number ("retract rate over 3 real meetings"),
 * and the report is the only place the user can read it.
 */
import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../electron/settings';
import { buildDiagnosticsReport, type DiagnosticsFacts } from '../electron/diagnostics';

function facts(over: Partial<DiagnosticsFacts> = {}): DiagnosticsFacts {
  return {
    appVersion: '1.0.4',
    packaged: true,
    platform: 'win32',
    arch: 'x64',
    osRelease: '10.0.26200',
    uiLang: 'zh',
    settings: defaultSettings('win32'),
    weakCrypto: false,
    knowledgeChars: 0,
    capture: { active: false },
    asr: { ready: true, ep: 'cloud-rt', state: 'listening' },
    localPython: 'no',
    errors: [],
    generatedAt: new Date('2026-12-23T00:00:00Z'),
    ...over,
  };
}

describe('diagnostics report — speculative ask', () => {
  it('reports fired / replaced / retract rate when counters exist', () => {
    const text = buildDiagnosticsReport(
      facts({ specAsk: { fired: 12, replaced: 3, debounced: 4, skipped: 2, retractRate: 0.2 } }),
    );
    expect(text).toContain('Speculative ask');
    expect(text).toContain('fired=12');
    expect(text).toContain('replaced=3');
    expect(text).toContain('retract=20%');
  });

  it('says so when the renderer has not reported yet', () => {
    expect(buildDiagnosticsReport(facts())).toContain('Speculative ask');
    expect(buildDiagnosticsReport(facts())).toContain('not reported');
  });

  it('survives counters that are internally inconsistent', () => {
    // the renderer is the untrusted side of this hop
    const text = buildDiagnosticsReport(
      facts({
        specAsk: { fired: -1, replaced: Number.NaN, debounced: 0, skipped: 0, retractRate: Number.POSITIVE_INFINITY },
      }),
    );
    expect(text).toContain('fired=0');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');
  });
});
