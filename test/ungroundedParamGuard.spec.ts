import { describe, expect, it } from 'vitest';
import {
  HISTORY_REF_FOLLOW_LINE,
  HISTORY_USE_LINE,
  UNGROUNDED_PARAM_GUARD_TAG,
  buildAnswerMessages,
  buildStablePrefix,
  buildUngroundedParamGuard,
  isPrivateParamQuery,
} from '../electron/llm/prompts';

describe('ungrounded private-parameter guardrail', () => {
  it('triggers on private-parameter follow-ups, never on generic technical questions', () => {
    expect(isPrivateParamQuery('正式环境终端会话超时与心跳口径是多少？按刚才确认的定稿回答。')).toBe(true);
    expect(isPrivateParamQuery('我们的缓存预热窗口设多少秒？')).toBe(true);
    expect(isPrivateParamQuery('接着刚才的正式口径，死信重投的次数和退避参数给我直接念一遍。')).toBe(true);
    expect(isPrivateParamQuery('线上双向 TLS 证书轮换的宽限期和观察指标口径再确认一遍。')).toBe(true);
    expect(isPrivateParamQuery('我们星耀推荐服务的缓存过期时间正式口径到底是多少秒？直接报个准数。')).toBe(true);
    // general CS / coding questions and pure behavioural stories stay untouched
    expect(isPrivateParamQuery('TCP 的 TIME_WAIT 状态持续多久？有什么作用？')).toBe(false);
    expect(isPrivateParamQuery('线程池的核心参数怎么设置？')).toBe(false);
    expect(isPrivateParamQuery('介绍一下你做过的最有挑战的项目')).toBe(false);
    expect(isPrivateParamQuery('帮我总结一下刚才的对话')).toBe(false);
    expect(isPrivateParamQuery('')).toBe(false);
  });

  it('injects a copy-verbatim rule when history exists and a no-invention rule without history', () => {
    const withHist = buildUngroundedParamGuard('刚才确认的限流阈值是多少？', true);
    expect(withHist).toContain(UNGROUNDED_PARAM_GUARD_TAG);
    expect(withHist).toContain('直接照抄');
    expect(withHist).toContain('不要因未检索到资料块而拒答');
    expect(withHist).toContain('通用技术原理题不受此限');

    const noHist = buildUngroundedParamGuard('刚才确认的限流阈值是多少？', false);
    expect(noHist).toContain('严禁编造');
    expect(noHist).not.toContain('直接照抄');
  });

  it('injects into segment user message when retrieval is empty, never touches stable system prefix', () => {
    const base = {
      mode: 'segment' as const,
      question: '正式环境支付网关重试上限是多少？',
      recentTranscript: [],
      history: [
        { role: 'user' as const, content: '支付网关重试定了吗' },
        { role: 'assistant' as const, content: '定了，重试 3 次，退避基数 120ms。' },
      ],
    };
    const msgs = buildAnswerMessages(base);
    const sys = msgs[0].content as string;
    expect(sys).toBe(buildStablePrefix({ resume: '', jd: '', lang: 'chinese' }));
    expect(sys).not.toContain(UNGROUNDED_PARAM_GUARD_TAG);
    const last = msgs[msgs.length - 1].content as string;
    expect(last).toContain(UNGROUNDED_PARAM_GUARD_TAG);
    // referential parameter follow-up must NOT also receive "不要复述上一题/不要沿用历史细节"
    expect(last).not.toContain(HISTORY_USE_LINE);
    expect(last).toContain(HISTORY_REF_FOLLOW_LINE);

    // generic question without retrieval must not carry the tag
    const general = buildAnswerMessages({ ...base, question: 'TCP TIME_WAIT 持续多久？' });
    expect(general[general.length - 1].content as string).not.toContain(UNGROUNDED_PARAM_GUARD_TAG);

    // once retrieval (QA / RAG / web) is present, guard yields to the retrieved material
    for (const extra of [
      { qaHit: { question: base.question, answer: '上限 3 次。' } },
      { ragContext: ['[资料|x] 重试上限 3 次'] },
      { webLines: ['官方文档：重试上限 3 次'] },
    ]) {
      const grounded = buildAnswerMessages({ ...base, ...extra });
      expect(grounded[grounded.length - 1].content as string).not.toContain(UNGROUNDED_PARAM_GUARD_TAG);
    }
  });

  it('applies in free mode too, leaving raw pass-through strings byte-identical otherwise', () => {
    const guarded = buildAnswerMessages({ mode: 'free', freeQuestion: '我们项目的采样率口径是多少？', recentTranscript: [] });
    expect(guarded[1].content as string).toContain(UNGROUNDED_PARAM_GUARD_TAG);
    const raw = buildAnswerMessages({ mode: 'free', freeQuestion: '帮我总结一下刚才的对话', recentTranscript: [] });
    expect(raw[1].content).toBe('帮我总结一下刚才的对话');
  });
});
