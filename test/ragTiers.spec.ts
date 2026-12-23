import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RAG_TIER_OPTIONS,
  MAX_RAG_CONTEXT_WEAK_CHARS,
  planRagTier,
  questionOverlap,
} from '../shared/ragTiers';

/**
 * KB-1 分档注入. The measured asymmetry this encodes: prepared answers are gated
 * at cosine 0.55 while document recall accepts 0.2, so "nothing really matched"
 * still fed ~2000 chars of uncached prefill into the first token.
 */
describe('planRagTier', () => {
  it('injects nothing when retrieval found nothing', () => {
    const p = planRagTier({ topLexical: 0, hitCount: 0 });
    expect(p).toEqual({ tier: 'none', budgetChars: 0, wording: 'none' });
  });

  it('treats a confident cosine as strong even with no shared wording', () => {
    // a paraphrase: same question, different words
    expect(planRagTier({ topCosine: 0.72, topLexical: 0.02, hitCount: 3 }).tier).toBe('strong');
  });

  it('treats literal term overlap as strong even when the embedding drifts', () => {
    // exact terms (NMS / 非极大值抑制) are where dense cosine drifts, lexical holds
    const p = planRagTier({ topCosine: 0.21, topLexical: 0.44, hitCount: 2 });
    expect(p.tier).toBe('strong');
    expect(p.wording).toBe('authoritative');
  });

  it('downgrades the exact measured false friend, not a fabricated score', () => {
    // The guide's own counter-example, in its own numbers: 易播项目用了哪几个线程池
    // ⇄ 进程可以创建多少线程 = cosine **0.614** / lexical 0.036. Topic-adjacent,
    // different question. 0.614 also clears QA_DIRECT_MIN_COSINE (0.55), which is
    // why "align strong with the prepared-answer bar" was the wrong alignment —
    // the bar exists for a different job. If this case lands on `strong`, KB-1
    // fails the very defect it was written for.
    const p = planRagTier({ topCosine: 0.614, topLexical: 0.036, hitCount: 3 });
    expect(p.tier).toBe('weak');
    expect(p.wording).toBe('advisory');
  });

  it('still treats a true paraphrase as strong (≥0.87 measured)', () => {
    expect(planRagTier({ topCosine: 0.88, topLexical: 0.04, hitCount: 2 }).tier).toBe('strong');
  });

  it('drops hits that are neither close nor sharing terms', () => {
    const p = planRagTier({ topCosine: 0.24, topLexical: 0.03, hitCount: 3 });
    expect(p).toEqual({ tier: 'none', budgetChars: 0, wording: 'none' });
  });

  it('treats a weak-but-present overlap as evidence even with a cold cosine', () => {
    expect(planRagTier({ topCosine: 0.3, topLexical: 0.31, hitCount: 1 }).tier).toBe('strong');
  });

  it('degrades to advisory when only the lexical channel answered', () => {
    // the pre-chunked KB needs no model, so its hits carry no cosine at all;
    // they clear the KB's own coverage floor and must not be silently dropped
    const p = planRagTier({ topLexical: 0.08, hitCount: 2 });
    expect(p.tier).toBe('weak');
    expect(p.wording).toBe('advisory');
  });

  it('keeps the status quo exactly when tiered injection is off', () => {
    const p = planRagTier(
      { topCosine: 0.05, topLexical: 0, hitCount: 3 },
      { enabled: false },
    );
    expect(p).toEqual({ tier: 'strong', budgetChars: 2000, wording: 'authoritative' });
  });

  it('accepts calibrated thresholds', () => {
    const o = { tStrong: 0.7, tWeak: 0.5 };
    expect(planRagTier({ topCosine: 0.62, topLexical: 0.01, hitCount: 2 }, o).tier).toBe('weak');
    expect(planRagTier({ topCosine: 0.75, topLexical: 0.01, hitCount: 2 }, o).tier).toBe('strong');
  });

  it('pins the initial thresholds to the documented values', () => {
    // 0.70, not 0.55: the measured false friend sits at 0.614, and a bar below
    // that ships it as authoritative
    expect(DEFAULT_RAG_TIER_OPTIONS.tStrong).toBe(0.7);
    expect(DEFAULT_RAG_TIER_OPTIONS.tWeak).toBe(0.35);
    expect(DEFAULT_RAG_TIER_OPTIONS.tLexical).toBe(0.3);
    expect(DEFAULT_RAG_TIER_OPTIONS.strongChars).toBe(2000);
    expect(DEFAULT_RAG_TIER_OPTIONS.weakChars).toBe(600);
  });
});

describe('questionOverlap', () => {
  it('is 1 when the question is a substring of the recall block', () => {
    expect(questionOverlap('线程池的核心参数', '线程池的核心参数有 corePoolSize 等')).toBe(1);
  });

  it('counts the share of the QUESTION that the block covers, not Jaccard', () => {
    // a 600-char chunk would make a Jaccard score vanish; coverage is what says
    // "the block talks about what I asked" regardless of block length
    const long = `线程池的核心参数包括 corePoolSize、maximumPoolSize。${'无关内容。'.repeat(120)}`;
    expect(questionOverlap('线程池的核心参数', long)).toBeGreaterThan(0.9);
  });

  it('is low for topic-adjacent but different questions', () => {
    expect(questionOverlap('易播项目用了哪几个线程池', '进程可以创建多少线程，与什么有关')).toBeLessThan(0.3);
  });

  it('ignores punctuation, width and case', () => {
    expect(questionOverlap('Redis 的持久化？', 'ＲＥＤＩＳ的持久化机制')).toBe(1);
  });

  it('is 0 for empty input on either side', () => {
    expect(questionOverlap('', '随便什么')).toBe(0);
    expect(questionOverlap('随便什么', '')).toBe(0);
  });
});

describe('questionOverlap — generic bigrams must not count as evidence', () => {
  it('is low for two questions that only share ordinary words', () => {
    // The false friend pair, scored against a chunk of ordinary thread-pool
    // prose. Plain character-bigram coverage reads 0.5+ here, which alone
    // clears the 0.30 lexical bar and forces `strong`.
    const block =
      '线程池的核心参数包括 corePoolSize 与 maximumPoolSize，队列满了之后走拒绝策略，' +
      '常见的有 AbortPolicy、CallerRunsPolicy，线程数怎么设置要看任务类型，内存占用也要盯。';
    expect(questionOverlap('易播项目用了哪几个线程池', block)).toBeLessThan(0.3);
    expect(questionOverlap('进程可以创建多少线程', block)).toBeLessThan(0.3);
  });

  it('still scores a flood-adjacent question high against its own chunk', () => {
    const block = '易播项目的线程池：tomcat 用 200 个线程，异步导出用 4 个，共几个线程池。';
    expect(questionOverlap('易播项目用了哪几个线程池', block)).toBeGreaterThan(0.5);
  });
});
