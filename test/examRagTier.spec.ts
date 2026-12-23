/**
 * KB-1 reaches 截屏问答 too.
 *
 * The exam path builds its own prompt, and its material block says 「优先依据它
 * 作答」 — an even stronger claim than the interview path's 「以资料为准」. It
 * retrieves through the SAME RagService, so it gets the same tier; leaving this
 * site on the old wording would put a confidently-wrong figure into a multiple
 * choice answer, which is the most expensive place to be wrong.
 */
import { describe, expect, it } from 'vitest';
import { buildExamAskMessages } from '../electron/llm/examPrompts';

const base = {
  subMode: 'aptitude' as const,
  question: '线程池的核心参数有哪些',
  ragBlock: '[文档|a.md] 线程池相关内容',
  answerLangZh: true,
};

describe('buildExamAskMessages — material wording', () => {
  it('keeps the old authoritative wording when no tier is given', () => {
    const text = JSON.stringify(buildExamAskMessages(base));
    expect(text).toContain('优先依据它作答');
  });

  it('does not tell the model to prefer a weak block', () => {
    const text = JSON.stringify(
      buildExamAskMessages({ ...base, ragTier: { tier: 'weak', budgetChars: 600, wording: 'advisory' } }),
    );
    expect(text).not.toContain('优先依据它作答');
    expect(text).toContain('可能相关');
  });

  it('drops the block entirely for the none tier', () => {
    const text = JSON.stringify(
      buildExamAskMessages({ ...base, ragTier: { tier: 'none', budgetChars: 0, wording: 'none' } }),
    );
    expect(text).not.toContain('线程池相关内容');
  });

  it('honours the weak budget instead of the hard 2500', () => {
    const long = `[文档|a.md] ${'内容'.repeat(800)}`;
    const text = buildExamAskMessages({
      ...base,
      ragBlock: long,
      ragTier: { tier: 'weak', budgetChars: 600, wording: 'advisory' },
    }).map((m) => m.content).join('\n');
    expect(text.length).toBeLessThan(1200);
  });
});

describe('a prepared answer must survive a blocked recall tier', () => {
  it('keeps 【知识库问答】 when the document hits tier none', () => {
    // The handler flattens the prepared answer INTO ragBlock, but the tier
    // describes document hits. Dropping the block on `none` therefore threw
    // away the user's own prepared answer, which before KB-1 was always
    // injected. A prepared answer has its own (much stricter) gate and is not
    // subject to the recall tier.
    const text = JSON.stringify(
      buildExamAskMessages({
        subMode: 'aptitude',
        question: '线程池的核心参数有哪些',
        ragBlock: '【知识库问答】线程池参数\n核心数与最大数',
        ragTier: { tier: 'none', budgetChars: 0, wording: 'none' },
        answerLangZh: true,
      }),
    );
    expect(text).toContain('核心数与最大数');
  });
});
