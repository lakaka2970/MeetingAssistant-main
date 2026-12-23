/**
 * P1-2: zero-latency local correction of technical terms in the ASR text.
 *
 * The rule is deliberately conservative — a correction that turns a right word
 * into a wrong one is worse than the typo it fixes. So this file is at least as
 * much about what must NOT change (correct terms, English tokens, numbers, code,
 * URLs, ambiguous homophones) as about what should.
 *
 * The glossary is the same term list P1-1 hands to the engine, so the two
 * features share one source of truth.
 */
import { describe, expect, it } from 'vitest';
import { correctTranscript, looksTechnical } from '../shared/asrCorrect';
import { runLocalCorrection } from '../electron/asr/correctionRunner';

describe('correctTranscript — the cases it should fix', () => {
  it('rewrites an exact homophone of a 6-char Chinese term', () => {
    const r = correctTranscript('这里用了非极大值移植', ['非极大值抑制']);
    expect(r.text).toBe('这里用了非极大值抑制');
    expect(r.changes).toEqual([{ from: '非极大值移植', to: '非极大值抑制' }]);
  });

  it('rewrites a near-homophone (pinyin edit distance 1) for a term of 3+ chars', () => {
    // 线程车 (xian cheng che) vs 线程池 (xian cheng chi): one letter off
    const r = correctTranscript('创建线程车的时候要注意', ['线程池']);
    expect(r.text).toBe('创建线程池的时候要注意');
    expect(r.changes).toEqual([{ from: '线程车', to: '线程池' }]);
  });

  it('supports 2-char exact homophones (the guide allows 2-6 char windows)', () => {
    // 向亮 (xiang liang) vs 向量 (xiang liang): exact homophone
    const r = correctTranscript('这个向亮很重要', ['向量']);
    expect(r.text).toBe('这个向量很重要');
  });

  it('leaves a correct term alone and reports no change', () => {
    const r = correctTranscript('线程池要注意', ['线程池']);
    expect(r.text).toBe('线程池要注意');
    expect(r.changes).toEqual([]);
  });

  it('rewrites every occurrence and keeps non-term text intact', () => {
    const r = correctTranscript('线程车和第二个线程车都要看', ['线程池']);
    expect(r.text).toBe('线程池和第二个线程池都要看');
    expect(r.changes).toHaveLength(2);
  });

  it('ignores empty / whitespace terms and duplicate glossary entries', () => {
    const r = correctTranscript('非极大值移植', ['', '  ', '非极大值抑制', '非极大值抑制']);
    expect(r.text).toBe('非极大值抑制');
    expect(r.changes).toHaveLength(1);
  });
});

describe('correctTranscript — what must NOT change', () => {
  it('never touches a correct English term (或 its casing)', () => {
    const text = '用 Redis 和 Kafka 做缓存，redis 也是';
    const r = correctTranscript(text, ['Redis', 'Kafka']);
    expect(r.text).toBe(text);
    expect(r.changes).toEqual([]);
  });

  it('does not rewrite a candidate that is itself another glossary term', () => {
    // 移植 and 抑制 are both in the glossary and both read "yizhi": the
    // candidate is a legitimate term, so it is not an error to fix
    expect(correctTranscript('这是移植', ['抑制', '移植']).text).toBe('这是移植');
  });

  it('skips ambiguous homophones (two glossary terms share one pinyin)', () => {
    const r = correctTranscript('一致', ['抑制', '移殖']);
    expect(r.text).toBe('一致');
  });

  it('skips inline code, fenced code and URLs', () => {
    const text =
      '调用 `非极大值移植` 见 https://example.com/非极大值移植\n```\n非极大值移植\n```';
    const r = correctTranscript(text, ['非极大值抑制']);
    expect(r.text).toBe(text);
    expect(r.changes).toEqual([]);
  });

  it('skips numbers and windows touching digits', () => {
    const text = '共 2024 年，线程车3个';
    const r = correctTranscript(text, ['线程池']);
    // the candidate is glued to a digit → left alone
    expect(r.text).toBe(text);
  });

  it('does nothing when the glossary has no Chinese terms (costs ~0)', () => {
    const text = '非极大值移植';
    const r = correctTranscript(text, ['Redis', 'Kafka', 'NMS']);
    expect(r.text).toBe(text);
    expect(r.changes).toEqual([]);
  });

  it('handles empty text and an empty glossary', () => {
    expect(correctTranscript('', ['非极大值抑制'])).toEqual({ text: '', changes: [] });
    expect(correctTranscript('非极大值移植', [])).toEqual({
      text: '非极大值移植',
      changes: [],
    });
  });

  it('does not cross punctuation or ASCII boundaries', () => {
    // 线程|车 is split by a comma: '线程' alone must not match a 2-char entry
    const r = correctTranscript('线程，车', ['线程池']);
    expect(r.text).toBe('线程，车');
  });
});


describe('runLocalCorrection — the three modes', () => {
  const terms = ['非极大值抑制'];

  it('off leaves the text alone and emits no log', () => {
    const r = runLocalCorrection('非极大值移植', 'off', terms);
    expect(r).toEqual({ text: '非极大值移植', logs: [] });
  });

  it('dry-run logs the would-be change with a dry-run marker but does not rewrite', () => {
    const r = runLocalCorrection('非极大值移植', 'dry-run', terms);
    expect(r.text).toBe('非极大值移植');
    expect(r.logs).toEqual(['[asr-correct] (dry-run) "非极大值移植"→"非极大值抑制"']);
  });

  it('on rewrites and logs without the dry-run marker', () => {
    const r = runLocalCorrection('非极大值移植', 'on', terms);
    expect(r.text).toBe('非极大值抑制');
    expect(r.logs).toEqual(['[asr-correct] "非极大值移植"→"非极大值抑制"']);
  });

  it('produces nothing at all when the glossary is empty', () => {
    const r = runLocalCorrection('非极大值移植', 'on', []);
    expect(r).toEqual({ text: '非极大值移植', logs: [] });
  });
});


describe('looksTechnical — the budget gate for the async LLM correction', () => {
  it('is true for a sentence containing a Latin technical token', () => {
    expect(looksTechnical('我们用 Redis 做缓存')).toBe(true);
    expect(looksTechnical('需要调整 corePoolSize')).toBe(true);
  });

  it('is true when a glossary term appears verbatim', () => {
    expect(looksTechnical('用线程池异步执行任务', ['线程池'])).toBe(true);
  });

  it('is true when a P1-2 pinyin candidate matches a glossary term', () => {
    expect(looksTechnical('这里用了非极大值移植', ['非极大值抑制'])).toBe(true);
  });

  it('is false for ordinary chit-chat with no term signal', () => {
    expect(looksTechnical('今天天气怎么样', ['非极大值抑制'])).toBe(false);
    expect(looksTechnical('好的，那我们开始吧')).toBe(false);
  });

  it('is false for empty text', () => {
    expect(looksTechnical('', ['Redis'])).toBe(false);
  });
});
