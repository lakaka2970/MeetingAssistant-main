/**
 * P1-2: applies the local pinyin correction according to the configured mode.
 *
 * `off` does nothing; `dry-run` computes and reports would-be changes but keeps
 * the original text (the observation mode the guide requires before enabling);
 * `on` rewrites. Returning the log lines instead of printing them makes the
 * three modes testable without a worker process.
 */
import { correctTranscript } from '../../shared/asrCorrect';
import type { LocalCorrectionMode } from '../../shared/protocol';

export interface CorrectionOutcome {
  /** the text to post onward */
  text: string;
  /** one log line per correction; empty when nothing changed or mode is off */
  logs: string[];
}

export function runLocalCorrection(
  text: string,
  mode: LocalCorrectionMode,
  glossaryTerms: string[],
): CorrectionOutcome {
  if (mode === 'off' || !glossaryTerms.length) return { text, logs: [] };
  const r = correctTranscript(text, glossaryTerms);
  if (!r.changes.length) return { text, logs: [] };
  const dry = mode === 'dry-run';
  const logs = r.changes.map(
    (c) => `[asr-correct]${dry ? ' (dry-run)' : ''} ${JSON.stringify(c.from)}→${JSON.stringify(c.to)}`,
  );
  return { text: mode === 'on' ? r.text : text, logs };
}
