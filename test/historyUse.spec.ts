import { describe, expect, it } from 'vitest';
import { buildAnswerMessages, HISTORY_USE_LINE } from '../electron/llm/prompts';
import { RICHNESS_MAX_TOKENS, buildStyleDirectives } from '../shared/answerStyle';

/**
 * Regression tests for the 2026-12-23 acceptance findings:
 *  - a follow-up question asked after a Redis question answered with Redis
 *    (fixed by putting the question first, followed by HISTORY_USE_LINE);
 *  - answers cut mid-word at the token cap (fixed by higher caps + FINISH_LINE).
 */

const base = {
  recentTranscript: [],
  answerLang: 'chinese' as const,
  history: [
    { role: 'user' as const, content: 'Redis 的持久化有哪几种方式？' },
    { role: 'assistant' as const, content: 'RDB 快照和 AOF 日志两种。' },
  ],
};

describe('history use in prompts', () => {
  it('multi-turn free mode puts the question first, then the history rule, then material', () => {
    const msgs = buildAnswerMessages({
      ...base,
      mode: 'free',
      freeQuestion: '介绍一下你做过最有挑战的一个项目。',
      ragContext: ['[doc] 工控远控项目'],
    });
    const last = msgs[msgs.length - 1];
    expect(last.role).toBe('user');
    const text = String(last.content);
    expect(text.startsWith('问题：介绍一下你做过最有挑战的一个项目。\n\n')).toBe(true);
    const ruleAt = text.indexOf(HISTORY_USE_LINE);
    const matAt = text.indexOf('【知识库召回】');
    expect(ruleAt).toBeGreaterThan(0);
    expect(matAt).toBeGreaterThan(ruleAt);
  });

  it('single-turn free mode keeps the original layout and adds no rule', () => {
    const msgs = buildAnswerMessages({
      recentTranscript: [],
      mode: 'free',
      freeQuestion: 'Redis 怎么持久化？',
      ragContext: ['[doc] RDB'],
    });
    const text = String(msgs[msgs.length - 1].content);
    expect(text).not.toContain(HISTORY_USE_LINE);
    expect(text.trim().endsWith('问题：Redis 怎么持久化？')).toBe(true);
  });

  it('history rule rides the fast context and never the stable prefix', () => {
    const withoutHist = buildAnswerMessages({ mode: 'free', freeQuestion: 'q', recentTranscript: [] });
    const withHist = buildAnswerMessages({ ...base, mode: 'free', freeQuestion: 'q', ragContext: ['[d] x'] });
    expect(String(withoutHist[0].content)).not.toContain(HISTORY_USE_LINE);
    expect(String(withHist[0].content)).toBe(String(withoutHist[0].content));
  });

  it('segment/continuous mode also carries the rule once history exists', () => {
    const msgs = buildAnswerMessages({
      ...base,
      mode: 'continuous',
      question: '什么是零拷贝？',
    });
    expect(String(msgs[msgs.length - 1].content)).toContain(HISTORY_USE_LINE);
    expect(String(msgs[0].content)).not.toContain(HISTORY_USE_LINE);
  });
});

describe('truncation backstop', () => {
  it('every rung tells the model to finish its last sentence', () => {
    for (const r of ['concise', 'standard', 'detailed'] as const) {
      expect(buildStyleDirectives(r, 'professional').join('\n')).toContain('最后一句必须说完整');
    }
  });

  it('token caps sit well above each rung char ceiling so a long answer can still finish', () => {
    // char ceilings from the directives: 150 / 400 / 800
    expect(RICHNESS_MAX_TOKENS.concise).toBeGreaterThan(150);
    expect(RICHNESS_MAX_TOKENS.standard).toBeGreaterThan(400 * 1.5);
    expect(RICHNESS_MAX_TOKENS.detailed).toBeGreaterThan(800 * 1.5);
  });
});
