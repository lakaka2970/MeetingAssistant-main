/**
 * KB-1 on the prompt side: the recall block's size and wording follow the
 * retrieval tier.
 *
 * The wording is the half that matters for correctness. Before this, a block of
 * material that merely shared a topic was introduced as 「项目、代码、数字以资料
 * 为准」 — an instruction to read it out as fact. The measured false-friend case
 * (cosine 0.614, lexical 0.036) is exactly what that instruction turns into a
 * confidently wrong statement.
 */
import { describe, expect, it } from 'vitest';
import { MAX_RAG_CONTEXT_CHARS, buildAnswerMessages, formatRagContext } from '../electron/llm/prompts';

const line = (n: number): string => `[文档|a.md] ${'内容'.repeat(n)}`;

describe('formatRagContext — tiers', () => {
  it('defaults to the strong wording and full budget (unchanged callers)', () => {
    const block = formatRagContext(['[文档|a.md] 正文']);
    expect(block).toContain('以此为准');
    expect(block).not.toContain('可能相关');
  });

  it('says a weak block may not be relevant, and does not claim it as fact', () => {
    const block = formatRagContext(['[文档|a.md] 正文'], [], {
      wording: 'advisory',
      budgetChars: 600,
    });
    expect(block).toContain('可能相关');
    expect(block).not.toContain('以此为准');
    expect(block).not.toContain('属于我的真实材料');
  });

  it('enforces the weak budget', () => {
    // 200 CJK chars per line; 600-char budget keeps at most 3
    const block = formatRagContext([line(100), line(100), line(100), line(100)], [], {
      wording: 'advisory',
      budgetChars: 600,
    });
    expect(block.length).toBeLessThan(600 + 200); // block header + up to 3 lines
    const kept = block.split('\n').filter((l) => l.startsWith('[文档'));
    expect(kept.length).toBeLessThanOrEqual(3);
  });

  it('returns nothing when the tier injects nothing', () => {
    expect(
      formatRagContext(['[文档|a.md] 正文'], ['X §1'], { wording: 'none', budgetChars: 0 }),
    ).toBe('');
  });

  it('keeps the full conflict warning only for the authoritative tier', () => {
    const strong = formatRagContext(['[文档|a.md] 正文'], ['ASSET §5'], {
      wording: 'authoritative',
      budgetChars: MAX_RAG_CONTEXT_CHARS,
    });
    expect(strong).toContain('口径未定');
    const weak = formatRagContext(['[文档|a.md] 正文'], ['ASSET §5'], {
      wording: 'advisory',
      budgetChars: 600,
    });
    // weak: name the sources, do not force the reader through both figures
    expect(weak).toContain('ASSET §5');
    expect(weak).not.toContain('不得只挑一个念');
  });
});

describe('buildAnswerMessages — free mode follows the tier too', () => {
  // 随便问 is where a typed prepared question most often hits, so a weak block
  // must not be introduced as fact there either — and the prepared-answer block
  // must not be told to defer to it.
  const free = (tier?: { tier: 'strong' | 'weak' | 'none'; budgetChars: number; wording: 'authoritative' | 'advisory' | 'none' }) =>
    buildAnswerMessages({
      mode: 'free',
      recentTranscript: [],
      freeQuestion: '线程池的核心参数是什么',
      ragContext: ['[文档|a.md] 线程池相关内容'],
      ragTier: tier as never,
      qaHit: tier?.wording === 'advisory' ? { question: '线程池参数', answer: '核心数与最大数' } : undefined,
    });

  it('claims the block as fact when no tier is given (unchanged callers)', () => {
    const text = JSON.stringify(free());
    expect(text).toContain('以资料为准');
  });

  it('does not claim a weak block as fact', () => {
    const text = JSON.stringify(
      free({ tier: 'weak', budgetChars: 600, wording: 'advisory' }),
    );
    expect(text).toContain('可能相关');
    expect(text).toContain('对不上就按通用理解作答');
  });

  it('does not tell the prepared answer to defer to a weak block', () => {
    const text = JSON.stringify(free({ tier: 'weak', budgetChars: 600, wording: 'advisory' }));
    // the authoritative phrase in the QA block is "资料是事实依据"
    expect(text).not.toContain('资料是事实依据');
  });

  it('injects nothing at all for the none tier', () => {
    const text = JSON.stringify(free({ tier: 'none', budgetChars: 0, wording: 'none' }));
    expect(text).not.toContain('线程池相关内容');
  });
});

describe('formatRagContext — a long first line must not empty the block', () => {
  it('still emits something when the first line alone exceeds the weak budget', () => {
    // One 810-char KB chunk under a 600-char budget used to `break` before
    // pushing anything, so the block came back '' — while the tier still said
    // `weak` with hits present, which also suppressed the web fallback.
    const long = `[知识库|X §1] ${'线程池的说明。'.repeat(120)}`;
    const block = formatRagContext([long], [], { wording: 'advisory', budgetChars: 600 });
    expect(block).not.toBe('');
    expect(block).toContain('可能相关');
    // clipped, not dropped
    const body = block.split('\n').slice(1).join('\n');
    expect(body.length).toBeLessThanOrEqual(600);
    expect(body.length).toBeGreaterThan(200);
  });
});
