/**
 * Answer style ladder (shared): how much to say and in what register. Pure data
 * + pure function — importable from main (stable prefix assembly) and renderer
 * (the quick-switcher). Output feeds the BYTE-STABLE system prompt, so nothing
 * here may vary per question; it varies only when the user moves the ladder.
 */

/** the rungs, in the order the UI shows them */
export const RICHNESS_STEPS = ['concise', 'standard', 'detailed'] as const;
export const EXPERTISE_STEPS = ['casual', 'professional', 'technical'] as const;

export type AnswerRichness = (typeof RICHNESS_STEPS)[number];
export type AnswerExpertise = (typeof EXPERTISE_STEPS)[number];

/**
 * Is this a rung at all? settings.json is hand-editable, and the only reader of
 * these two is {@link buildStyleDirectives}, which throws on a name it does not
 * have — so the check belongs on the way in, not in the prompt builder.
 */
export function isRichness(value: unknown): value is AnswerRichness {
  return (RICHNESS_STEPS as readonly string[]).includes(value as string);
}

export function isExpertise(value: unknown): value is AnswerExpertise {
  return (EXPERTISE_STEPS as readonly string[]).includes(value as string);
}

/** the v1.0.0 behaviour: teleprompter default, no extra register directive */
export const DEFAULT_RICHNESS: AnswerRichness = 'standard';
export const DEFAULT_EXPERTISE: AnswerExpertise = 'professional';

/**
 * Factual interview answers default to a lower sampling temperature (0.25 vs
 * the chat-adapter generic 0.5) so figures/terms are steadier and hallucination
 * is less tempting. A/B-tunable via settings.llm.answerTemperature.
 */
export const DEFAULT_ANSWER_TEMPERATURE = 0.25;

export function sanitizeAnswerTemperature(
  value: unknown,
  fallback = DEFAULT_ANSWER_TEMPERATURE,
): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2
    ? value
    : fallback;
}

/**
 * 精简/标准 是照着念的档位，代码念不出来：默认用文字讲思路，确需示意时留一个
 * 三行内的最小片段（原 linux-support 分支的"最多 3 行"与此合并为一条）。
 */
const NO_CODE_LINE = '- 不要输出代码块或伪代码，用文字讲清思路；确需贴代码时最多 3 行；';

/**
 * Every rung ends the same way. A half sentence is the one failure a
 * teleprompter cannot recover from: the reader has no way to finish it, and the
 * hard token cap below is what used to produce it (measured 2026-12-23 — the
 * model ignored the char ceiling and got cut mid-word at 1100 tokens).
 */
const FINISH_LINE = '- 最后一句必须说完整，写完即收住；宁可少讲一层，也不要停在句子中间；';

/** structure line + spoken-length line per richness step */
const RICHNESS: Record<AnswerRichness, string[]> = {
  concise: [
    '- 第一句先给结论，最多再补 1-2 个短要点；',
    '- 全文控制在 15-25 秒内可念完（约 60-120 字），不得超过 150 字；',
    NO_CODE_LINE,
    FINISH_LINE,
  ],
  standard: [
    '- 第一句先给结论或直接回应，再展开 1-3 个短要点，写完即停；',
    '- 全文控制在 30-60 秒内可念完（约 150-350 字），不得超过 400 字；',
    '- 不用多级标题、表格；不复述问题、不写结尾总结段；',
    NO_CODE_LINE,
    FINISH_LINE,
  ],
  detailed: [
    '- 第一句先给结论，再分层展开 3-5 个要点，每层一句话说清；',
    '- 全文控制在 90-150 秒内可念完（约 400-700 字），不得超过 800 字；到达上限就收尾，不要为了讲全而超长；',
    // no NO_CODE_LINE here on purpose: detailed is the one rung that may show code
    FINISH_LINE,
  ],
};

/**
 * professional contributes no line of its own — the wording the persona already
 * carries is the professional register, and adding one would move the cached
 * prefix for every existing install.
 */
const EXPERTISE: Record<AnswerExpertise, string[]> = {
  casual: ['- 用大白话说，不得不用的术语就地解释一句；'],
  professional: [],
  technical: ['- 可以直接上术语与指标，并补一句复杂度或方案权衡；'],
};

export function buildStyleDirectives(
  richness: AnswerRichness,
  expertise: AnswerExpertise,
): string[] {
  return [...RICHNESS[richness], ...EXPERTISE[expertise]];
}

/**
 * Hard output backstop per rung (tokens). The char budget in the directives is
 * the soft guide the model aims at; this caps runaway generation so "standard"
 * can never silently become a detailed-level essay. Chinese runs roughly
 * 1 char/token, so each cap sits a little above its rung's char ceiling.
 *
 * Raised on 2026-12-23 after the acceptance run: the model ignores the char
 * ceiling under a long technical prompt (1331–2821 chars measured) and a cap
 * that is only "a little above" the ceiling cut those answers mid-word. The
 * caps now leave room for an over-long answer to still finish its sentence;
 * {@link FINISH_LINE} is what keeps the length itself in check.
 */
export const RICHNESS_MAX_TOKENS: Record<AnswerRichness, number> = {
  concise: 300,
  standard: 800,
  detailed: 1600,
};
