/**
 * Confidence tiers for the knowledge-base recall block (KB-1).
 *
 * The asymmetry this fixes: a prepared answer is only printed when it clears
 * cosine 0.55 (./qaSelect), but document recall accepts 0.2 — so a question the
 * knowledge base has nothing on still shipped ~2000 chars of uncached prefill
 * (≈1500–2500 tokens) into the first token, with a prompt line calling it 「事实
 * 依据」. Measured failure this encodes: 「易播项目用了哪几个线程池」 ⇄ 「进程可以
 * 创建多少线程」 scores cosine 0.614 with lexical 0.036 — adjacent topic, different
 * question — and 0.614 alone would clear the prepared-answer bar.
 *
 * Three consequences, all in one place so they are reviewable and testable:
 *   strong → full budget, the existing authoritative wording;
 *   weak   → a fraction of the budget, wording that says "may be relevant";
 *   none   → no block at all (and only then is a web fallback allowed).
 *
 * Pure: no fs, no electron, no network.
 */
import { normalizeQuestion } from './lexicalIndex';

/** RAG block budget for the strong tier (kept at the pre-tier value) */
export const MAX_RAG_CONTEXT_CHARS = 2000;
/**
 * Budget for the weak tier. Cuts the uncached prefill by roughly two thirds
 * while still showing the model what the material is about.
 */
export const MAX_RAG_CONTEXT_WEAK_CHARS = 600;

export type RagTier = 'strong' | 'weak' | 'none';

/**
 * File names that are interview question banks rather than personal project
 * docs. Prompt labels these as 参考题集 so the model does not read out an
 * example project from a workbook ("我介绍的天天气系统") as its own experience.
 */
export function isQuestionBankRef(ref?: string): boolean {
  return /面经|题库|八股/.test(ref ?? '');
}
export type RagWording = 'authoritative' | 'advisory' | 'none';

export interface RagTierOptions {
  /** when false the plan is the pre-KB-1 behaviour (strong / 2000 / authoritative) */
  enabled?: boolean;
  /** best dense cosine that makes a hit authoritative (aligned with QA_DIRECT_MIN_COSINE) */
  tStrong?: number;
  /** below this a dense hit is not worth injecting at all */
  tWeak?: number;
  /** question-token coverage that counts as literal evidence regardless of cosine */
  tLexical?: number;
  strongChars?: number;
  weakChars?: number;
}

export const DEFAULT_RAG_TIER_OPTIONS: Required<RagTierOptions> = {
  enabled: true,
  // 0.70, NOT the prepared-answer bar (0.55). Aligning with that bar was the
  // wrong move: the guide's own measured false friend sits at cosine 0.614
  // (易播项目用了哪几个线程池 ⇄ 进程可以创建多少线程), so 0.55 would ship exactly
  // the block KB-1 exists to stop. Read the 0.614 case as the anchor instead —
  // strong starts above it.
  tStrong: 0.7,
  tWeak: 0.35,
  tLexical: 0.3,
  strongChars: MAX_RAG_CONTEXT_CHARS,
  weakChars: MAX_RAG_CONTEXT_WEAK_CHARS,
};

export interface TierInput {
  /** dense cosine of the best hit; undefined when only the lexical channel answered */
  topCosine?: number;
  /** question-token coverage between the question and the best hit, 0..1 */
  topLexical: number;
  hitCount: number;
}

export interface TierPlan {
  tier: RagTier;
  /** char budget for this tier */
  budgetChars: number;
  /** which wording the prompt must use */
  wording: RagWording;
}

/**
 * Decide how much retrieved material may enter the prompt, and how strongly the
 * prompt may claim it.
 *
 * The lexical channel alone (no cosine) lands on `weak` rather than `none`: it
 * is the knowledge base's own ranked output behind its own coverage floor, it
 * costs no model, and dropping it would silence a machine with no embedder.
 * `topLexical === 0` with no cosine, on the other hand, IS `none` — nothing
 * says the two texts are related.
 */
export function planRagTier(i: TierInput, o: RagTierOptions = {}): TierPlan {
  const opt = { ...DEFAULT_RAG_TIER_OPTIONS, ...o };
  if (!opt.enabled) {
    return { tier: 'strong', budgetChars: opt.strongChars, wording: 'authoritative' };
  }
  if (i.hitCount <= 0) return { tier: 'none', budgetChars: 0, wording: 'none' };

  const lexical = Math.max(0, Math.min(1, i.topLexical));
  if (lexical >= opt.tLexical) {
    return { tier: 'strong', budgetChars: opt.strongChars, wording: 'authoritative' };
  }
  // no cosine (undefined) or NaN → the lexical channel is the only evidence
  const cos = typeof i.topCosine === 'number' && Number.isFinite(i.topCosine) ? i.topCosine : undefined;
  if (cos === undefined) {
    return lexical > 0
      ? { tier: 'weak', budgetChars: opt.weakChars, wording: 'advisory' }
      : { tier: 'none', budgetChars: 0, wording: 'none' };
  }
  if (cos >= opt.tStrong) return { tier: 'strong', budgetChars: opt.strongChars, wording: 'authoritative' };
  if (cos >= opt.tWeak) return { tier: 'weak', budgetChars: opt.weakChars, wording: 'advisory' };
  return { tier: 'none', budgetChars: 0, wording: 'none' };
}

/**
 * Share of the question's (idf-free) character bigrams that occur anywhere in
 * `block`.
 *
 * Coverage of the QUESTION, not Jaccard against the block: a recall chunk is
 * 600–2000 chars and would drive any symmetric overlap to ~0, while the thing
 * that actually needs measuring is "does this block talk about what I asked".
 * `questionSimilarity` in ./qaPairs answers the other question (are these two
 * the SAME question) and stays the right tool for the prepared-answer gate.
 */
export function questionOverlap(question: string, block: string): number {
  const q = stripToTokens(question);
  const b = stripToTokens(block);
  if (!q || !b) return 0;
  if (b.includes(q)) return 1;
  const chars = [...q];
  if (chars.length < MIN_OVERLAP_RUN) return 0;
  // Contiguous runs only, and at least MIN_OVERLAP_RUN characters long.
  //
  // Counting every bigram separately is far too generous: two questions on the
  // same subject share ordinary bigrams (线程, 数怎么, 设置) and score 0.5+, which
  // alone clears the 0.30 lexical bar and promotes material the embedding had
  // already rejected. Measured on the guide's false-friend pair against a
  // thread-pool paragraph: ~0.78 with per-bigram counting, ~0.2 with runs.
  const matched: boolean[] = [];
  for (let i = 0; i + MIN_OVERLAP_RUN <= chars.length; i++) {
    matched.push(b.includes(chars.slice(i, i + MIN_OVERLAP_RUN).join('')));
  }
  // extend each hit to the longest run it starts, without double-counting
  let covered = 0;
  for (let i = 0; i < matched.length; i++) {
    if (!matched[i] || (i > 0 && matched[i - 1])) continue;
    let len = MIN_OVERLAP_RUN;
    while (i + len < chars.length && b.includes(chars.slice(i, i + len + 1).join(''))) len++;
    covered += len;
  }
  return covered / chars.length;
}

/** normalise, then drop spaces: `公众 宣传` must match `公众宣传` */
function stripToTokens(s: string): string {
  return normalizeQuestion(s).replace(/\s+/g, '');
}

/** shortest contiguous match that counts as evidence (see questionOverlap) */
const MIN_OVERLAP_RUN = 3;

function bigramsOf(s: string): string[] {
  const chars = [...s];
  if (chars.length === 1) return chars;
  const out: string[] = [];
  for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
  return out;
}
