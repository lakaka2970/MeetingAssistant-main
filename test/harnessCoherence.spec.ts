import { describe, expect, it } from 'vitest';
import {
  FOCUSED_TRANSCRIPT_CHARS,
  MAX_CONTEXT_CHARS,
  buildAnswerMessages,
  formatQaBlock,
  questionHint,
} from '../electron/llm/prompts';

describe('LLM harness coherence (2026-12-23 core review)', () => {
  it('removes source-priority contradictions from both interview and free system prompts', () => {
    for (const mode of ['continuous', 'free'] as const) {
      const msgs = buildAnswerMessages({
        mode,
        question: 'q',
        freeQuestion: 'q',
        recentTranscript: [],
        resume: '项目：远控软件',
      });
      const sys = msgs[0].content as string;
      expect(sys).not.toContain('只能使用【简历】');
      expect(sys).not.toContain('以你本人已掌握的知识直接作答');
      expect(sys).not.toContain('不得改写或省略');
      expect(sys).toContain('事实优先级');
      expect(sys).toContain('不擅自添加资料没有的机制或指标');
    }
  });

  it('keeps coding hints consistent with spoken (no-code) vs detailed rungs', () => {
    const std = questionHint('coding', 'standard');
    expect(std).toContain('不贴代码块');
    expect(std).not.toContain('直接给代码');
    const det = questionHint('coding', 'detailed');
    expect(det).toContain('核心代码');
    const behStd = questionHint('behavioral', 'standard');
    expect(behStd).toContain('篇幅服从上面的限制');
    // hint flows into the user message with the active rung
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '手写一个 LRU 缓存',
      recentTranscript: [],
      richness: 'standard',
    });
    expect(msgs[msgs.length - 1].content).toContain('不贴代码块');
  });

  it('gives transcript lines speaker roles without touching the cached system prefix', () => {
    const baseInput = {
      mode: 'continuous' as const,
      question: '这个方案有什么风险？',
      recentTranscript: ['Redis 持久化怎么做？', '我们线上一般开 AOF。', '那这个方案有什么风险？'],
    };
    const withRoles = buildAnswerMessages({
      ...baseInput,
      recentSpeakers: ['them', 'me', 'them'],
    });
    const plain = buildAnswerMessages(baseInput);
    expect(withRoles[0].content).toBe(plain[0].content);
    const last = withRoles[withRoles.length - 1].content as string;
    expect(last).toContain('面试官：Redis 持久化怎么做？');
    expect(last).toContain('我：我们线上一般开 AOF。');
    // legacy callers without speakers keep the unlabelled format
    expect(plain[plain.length - 1].content).not.toContain('面试官：Redis');
  });

  it('trims surrounding transcript for standalone questions, keeps full window for follow-ups', () => {
    const longLine = (i: number) => `第${i}句面试官补充说明的话，里面包含若干背景描述与约束条件。`.repeat(4);
    const recentTranscript = Array.from({ length: 30 }, (_, i) => longLine(i));
    const standalone = buildAnswerMessages({
      mode: 'continuous',
      question: 'Redis 的持久化有哪几种方式？',
      recentTranscript,
    });
    const followUp = buildAnswerMessages({
      mode: 'continuous',
      question: '那它有什么缺点？',
      recentTranscript,
    });
    const blockOf = (m: { content: unknown }[]) => {
      const s = String(m[m.length - 1].content);
      return s.slice(s.indexOf('【最近的对话转录】'), s.indexOf('【知识库') > 0 ? s.indexOf('【知识库') : s.indexOf('面试官刚才说'));
    };
    const standLen = blockOf(standalone).length;
    const followLen = blockOf(followUp).length;
    expect(standLen).toBeLessThan(followLen);
    expect(standLen).toBeLessThanOrEqual(FOCUSED_TRANSCRIPT_CHARS + 60);
    expect(followLen).toBeGreaterThan(FOCUSED_TRANSCRIPT_CHARS);
    expect(MAX_CONTEXT_CHARS).toBe(2400);
  });

  it('prioritises the prepared answer over recalled docs when both are present', () => {
    expect(formatQaBlock('q', 'a', true, true)).not.toContain('冲突时采用资料');
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: 'Redis 持久化有哪些？',
      recentTranscript: [],
      qaHit: { question: 'Redis 持久化有哪些', answer: 'RDB、AOF 与混合持久化。' },
      ragContext: ['[文档|面经.pdf] 有人说只用 AOF 就够了'],
    });
    const last = msgs[msgs.length - 1].content as string;
    expect(last).toContain('以我的答案为准');
    expect(last).not.toContain('两者冲突时以资料为准');
  });
});

describe('project-intro classification & anti-impersonation guard', () => {
  it('classifies high-frequency project-intro asks as behavioral', async () => {
    const { classifyQuestion } = await import('../shared/textHeuristics');
    expect(classifyQuestion('介绍一下你做过最有挑战的一个项目。')).toBe('behavioral');
    expect(classifyQuestion('项目经历能简单说说吗')).toBe('behavioral');
    expect(classifyQuestion('讲讲 Redis 的持久化原理')).toBe('technical');
    expect(classifyQuestion('请实现一个 LRU 缓存函数')).toBe('coding');
  });

  it('appends the no-fabrication guard ONLY for behavioural asks with empty recall', () => {
    const q = '介绍一下你做过最有挑战的一个项目。';
    for (const mode of ['free', 'segment'] as const) {
      const empty = buildAnswerMessages({ mode, question: q, freeQuestion: q, recentTranscript: [] });
      expect(String(empty[empty.length - 1].content)).toContain('不要虚构具体项目');
      const withRag = buildAnswerMessages({ mode, question: q, freeQuestion: q, recentTranscript: [], ragContext: ['[参考题集|面经.pdf] 资料原文'] });
      expect(String(withRag[withRag.length - 1].content)).not.toContain('本次未检索到');
    }
    // non-behavioural / pure instructions never get the guard appended
    const summary = buildAnswerMessages({ mode: 'free', freeQuestion: '帮我总结一下刚才的对话', recentTranscript: [] });
    expect(summary[summary.length - 1].content).toBe('帮我总结一下刚才的对话');
  });
});
