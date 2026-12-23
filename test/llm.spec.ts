import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'http';
import {
  SseParser,
  extractDelta,
  extractMessageText,
  toProxyRules,
  chatOnce,
  chatStream,
  type ChatMessage,
} from '../electron/llm/adapter';
import {
  buildAnswerMessages,
  buildMemoUpdateMessages,
  buildPrewarmMessages,
  buildStablePrefix,
  buildTranslateMessages,
  buildVisionMessages,
  clampMemo,
  clampTranscript,
  classifyQuestion,
  formatQaBlock,
  formatRagContext,
  formatWebBlock,
  isLikelyQuestion,
  langDirective,
  questionHint,
  smartClip,
  JD_PRIORITY,
  MAX_BACKGROUND_CHARS,
  MAX_CONTEXT_CHARS,
  MAX_MEMO_CHARS,
  MAX_RAG_CONTEXT_CHARS,
  RESUME_PRIORITY,
  type PromptLayers,
} from '../electron/llm/prompts';
import { buildStyleDirectives } from '../shared/answerStyle';
import { PERSONA_TEXT_MAX, PROMPT_OVERRIDE_MAX_CHARS } from '../shared/personas';
import { DEFAULT_PERSONA_TEMPLATE } from '../shared/promptLayers';

describe('SseParser', () => {
  it('parses complete events', () => {
    const p = new SseParser();
    expect(p.push('data: {"a":1}\n\ndata: {"b":2}\n\n')).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('handles payloads split across chunks', () => {
    const p = new SseParser();
    expect(p.push('data: {"a"')).toEqual([]);
    expect(p.push(':1}\n')).toEqual(['{"a":1}']);
  });

  it('handles CRLF and ignores non-data lines', () => {
    const p = new SseParser();
    expect(p.push(': comment\r\nevent: x\r\ndata: {"a":1}\r\n\r\n')).toEqual(['{"a":1}']);
  });

  it('stops at [DONE]', () => {
    const p = new SseParser();
    expect(p.push('data: {"a":1}\n\ndata: [DONE]\n\ndata: {"b":2}\n\n')).toEqual(['{"a":1}']);
    expect(p.done).toBe(true);
    expect(p.push('data: {"c":3}\n\n')).toEqual([]);
  });
});

describe('extractDelta', () => {
  it('extracts streaming delta content', () => {
    expect(extractDelta('{"choices":[{"delta":{"content":"你好"}}]}')).toBe('你好');
  });
  it('tolerates role-only/empty deltas and bad json', () => {
    expect(extractDelta('{"choices":[{"delta":{"role":"assistant"}}]}')).toBe('');
    expect(extractDelta('not json')).toBe('');
  });
});

describe('buildAnswerMessages', () => {
  it('segment mode quotes the target sentence and includes context', () => {
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '你们的核心优势是什么？',
      recentTranscript: ['我们先自我介绍', '你们的核心优势是什么？'],
    });
    expect(msgs[0].role).toBe('system');
    expect(msgs[1].content).toContain('你们的核心优势是什么？');
    expect(msgs[1].content).toContain('我们先自我介绍');
  });

  it('continuous mode without a resolved question falls back to the latest speech', () => {
    const msgs = buildAnswerMessages({ mode: 'continuous', recentTranscript: ['刚才那句'] });
    expect(msgs[1].content).toContain('面试官最新的话');
  });

  it('continuous mode with the resolved question quotes it (v1 label bug fix)', () => {
    const msgs = buildAnswerMessages({
      mode: 'continuous',
      question: '你为什么从上一家公司离职？',
      recentTranscript: ['寒暄', '你为什么从上一家公司离职？'],
    });
    const user = msgs[msgs.length - 1].content as string;
    expect(user).toContain('你为什么从上一家公司离职？');
    expect(user).not.toContain('对方最新发言');
  });

  it('teleprompter persona: first-person, read-aloud output', () => {
    const msgs = buildAnswerMessages({ mode: 'segment', question: 'x', recentTranscript: [] });
    const sys = msgs[0].content as string;
    expect(sys).toContain('提词');
    expect(sys).toContain('第一人称');
    expect(sys).toContain('照着念');
    expect(sys).toContain('绝不编造');
  });

  it('free mode passes the user question through', () => {
    const msgs = buildAnswerMessages({
      mode: 'free',
      freeQuestion: '帮我总结一下刚才的对话',
      recentTranscript: [],
    });
    // no context/KB => a directives-only system head plus the raw question
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe('system');
    expect(msgs[1].role).toBe('user');
    expect(msgs[1].content).toBe('帮我总结一下刚才的对话');
  });

  it('free mode does NOT inject the meeting-assistant persona (truthful model identity)', () => {
    const withCtx = buildAnswerMessages({
      mode: 'free',
      freeQuestion: '你是什么模型',
      recentTranscript: ['对方说了些话'],
      background: '我的简历',
    });
    const joined = JSON.stringify(withCtx);
    expect(joined).not.toContain('实时会议/面试助手');
    expect(joined).not.toContain('帮用户想好接下来怎么回答');
    // reference material is offered, not a persona
    // reference material is offered, not a persona: the stable head carries the
    // constant background, the per-question material rides the user turn
    expect(joined).toContain('供回答参考');
    expect(joined).toContain('与问题相关的资料');
    expect(withCtx[withCtx.length - 1].content).toContain('你是什么模型');
  });

  it('free mode carries the ladder no-code rule for 精简/标准 only', () => {
    const free = (richness: 'concise' | 'standard' | 'detailed') =>
      JSON.stringify(
        buildAnswerMessages({ mode: 'free', freeQuestion: '讲讲 IOCP', recentTranscript: [], richness }),
      );
    expect(free('concise')).toContain('不要输出代码块');
    expect(free('standard')).toContain('不要输出代码块');
    expect(free('detailed')).not.toContain('不要输出代码块');
  });

  it('answerLang hook steers the reply language (default chinese)', () => {
    const zh = buildAnswerMessages({ mode: 'segment', question: 'x', recentTranscript: [] });
    expect(zh[0].content).toContain('【中文】');
    expect(zh[0].content).not.toContain('【英文】');

    const en = buildAnswerMessages({
      mode: 'segment',
      question: 'x',
      recentTranscript: [],
      answerLang: 'english',
    });
    expect(en[0].content).toContain('【英文】');
    expect(en[0].content).not.toContain('- 用【中文】回答');

    const enCont = buildAnswerMessages({
      mode: 'continuous',
      recentTranscript: ['a'],
      answerLang: 'english',
    });
    expect(enCont[0].content).toContain('【英文】');
  });
});

describe('isLikelyQuestion (continuous-mode gate)', () => {
  it('accepts real questions (zh + en)', () => {
    expect(isLikelyQuestion('你们的核心优势是什么？')).toBe(true);
    expect(isLikelyQuestion('能不能介绍一下你的项目')).toBe(true);
    expect(isLikelyQuestion('请问你怎么看这个方向')).toBe(true);
    expect(isLikelyQuestion('Could you tell me about your experience?')).toBe(true);
    expect(isLikelyQuestion('How do you handle conflict')).toBe(true);
  });
  it('rejects short/statement fragments', () => {
    expect(isLikelyQuestion('嗯')).toBe(false);
    expect(isLikelyQuestion('好的')).toBe(false);
    expect(isLikelyQuestion('我明白了')).toBe(false);
  });
  it('treats long utterances (>=40 chars) as likely-answerable', () => {
    const long = '我们这边其实一直在做这个方向的落地大概有三年了积累了不少经验和数据也踩过很多坑希望多交流一下';
    expect(long.length).toBeGreaterThanOrEqual(40);
    expect(isLikelyQuestion(long)).toBe(true);
  });
});

describe('buildAnswerMessages history (session coherence)', () => {
  it('injects prior Q&A between system and the new user turn', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: '上一个问题' },
      { role: 'assistant', content: '上一个回答' },
    ];
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '新问题',
      recentTranscript: [],
      history,
    });
    expect(msgs[0].role).toBe('system');
    expect(msgs[1]).toEqual(history[0]);
    expect(msgs[2]).toEqual(history[1]);
    expect(msgs[msgs.length - 1].content).toContain('新问题');
  });
  it('translate mode ignores history entirely', () => {
    const msgs = buildAnswerMessages({
      mode: 'translate',
      question: 'Hello',
      recentTranscript: [],
      history: [{ role: 'user', content: 'leak?' }],
    });
    expect(JSON.stringify(msgs)).not.toContain('leak?');
  });
});

describe('dual-slot material injection (resume / JD)', () => {
  it('injects resume + JD as delimited sections of the system prompt', () => {
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: 'x',
      recentTranscript: [],
      resume: '我做过一个实时音频转录项目，用 whisper + DirectML。',
      jd: '岗位职责：负责语音产品研发。',
    });
    const sys = msgs[0].content as string;
    expect(sys).toContain('【简历】');
    expect(sys).toContain('DirectML');
    expect(sys).toContain('【岗位JD】');
    expect(sys).toContain('语音产品研发');
  });
  it('legacy background is treated as resume material (compat)', () => {
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: 'x',
      recentTranscript: [],
      background: '我的全局知识库内容',
    });
    const sys = msgs[0].content as string;
    expect(sys).toContain('【简历】');
    expect(sys).toContain('我的全局知识库内容');
  });
  it('omits sections when empty', () => {
    const msgs = buildAnswerMessages({ mode: 'segment', question: 'x', recentTranscript: [], background: '  ' });
    const sys = msgs[0].content as string;
    // the persona text may mention 【简历】 in its rules — check section headers
    expect(sys).not.toContain('【简历】（');
    expect(sys).not.toContain('【岗位JD】（');
    expect(sys).not.toContain('【简历结束】');
  });
  it('caps oversized material to the char budget', () => {
    const huge = 'A'.repeat(20000);
    const msgs = buildAnswerMessages({ mode: 'segment', question: 'x', recentTranscript: [], resume: huge });
    const sys = msgs[0].content as string;
    // system prompt = persona + <=8000 material chars + delimiters
    expect(sys.length).toBeLessThan(9000);
  });
  it('translate mode never carries material', () => {
    const msgs = buildAnswerMessages({
      mode: 'translate',
      question: 'Hello',
      recentTranscript: [],
      resume: '机密简历内容',
      jd: '机密JD内容',
    });
    const joined = JSON.stringify(msgs);
    expect(joined).not.toContain('机密简历内容');
    expect(joined).not.toContain('机密JD内容');
  });
});

describe('buildStablePrefix (prefix-cache friendliness)', () => {
  it('is byte-stable: identical inputs yield the identical string', () => {
    const a = buildStablePrefix({ resume: '简历内容', jd: 'JD内容', lang: 'chinese' });
    const b = buildStablePrefix({ resume: '简历内容', jd: 'JD内容', lang: 'chinese' });
    expect(a).toBe(b);
    expect(a).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{13}/); // no dates / timestamps
  });
  it('is the entire system message of segment/continuous requests', () => {
    const prefix = buildStablePrefix({ resume: 'R', jd: 'J', lang: 'english' });
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: 'q',
      recentTranscript: ['a'],
      resume: 'R',
      jd: 'J',
      answerLang: 'english',
    });
    expect(msgs[0].content).toBe(prefix);
  });
  it('gives the full budget to a lone slot', () => {
    const huge = 'B'.repeat(20000);
    const p = buildStablePrefix({ jd: huge, lang: 'chinese' });
    expect(p).toContain('B'.repeat(MAX_BACKGROUND_CHARS));
  });
});

// ---------- v1.0.1: layered stable prefix (style ladder / persona library / overrides) ----------
describe('buildStablePrefix layers (v1.0.1 prompt engineering)', () => {
  const resume = '项目经历：实时转录系统。';
  const jd = '职责：负责高并发服务。';
  const withLayers = (layers?: PromptLayers) => buildStablePrefix({ resume, jd, lang: 'chinese', layers });

  // C-缓存 (spec §4): the default prefix is byte-stable — it may only move when
  // the ladder itself changes, never per question.
  it('with no layers it is the current default prefix byte-for-byte', () => {
    const v100 = [
      '你是我的实时面试提词器。我正在参加面试，屏幕上是面试官说话的实时转录。',
      '你输出的内容就是我接下来要照着念的话，必须遵守：',
      '- 全程用第一人称「我」，口语自然，让我可以一字不改地念出来；',
      '- 第一句先给结论或直接回应，再展开 1-3 个短要点，写完即停；',
      '- 全文控制在 30-60 秒内可念完（约 150-350 字），不得超过 400 字；',
      '- 不用多级标题、表格；不复述问题、不写结尾总结段；',
      '- 不要输出代码块或伪代码，用文字讲清思路；确需贴代码时最多 3 行；',
      '- 最后一句必须说完整，写完即收住；宁可少讲一层，也不要停在句子中间；',
      '- 不用 Markdown 标题、编号、加粗等书面格式，分点直接换行；',
      '- 行为/经历类问题讲清真实过程与结果（背景→我做了什么→结果），不机械套标题；',
      '- 技术类问题先一句话讲思路，再给关键点，必要时给复杂度或对比结论；',
      '- 我的经历、项目与数字以我的简历、个人背景及下方提供的项目资料、标准答案为准，绝不编造其中没有的公司、项目或指标；',
      '- 没把握的问题，给出稳妥的通用说法，或一句得体的争取思考时间的话术。',
      '',
      '【简历】（我的真实资料，回答只能基于此）',
      resume,
      '【简历结束】',
      '',
      '【岗位JD】（本场面试针对的职位，回答向它贴合）',
      jd,
      '【岗位JD结束】',
      '',
      '- 把下方提供的资料当作你早已熟悉的积累，用你自己的话自然、自信、口语化地讲出来；',
      '- 禁止出现"知识库、资料、检索、召回、依据你项目资料、根据文档"等来源性措辞；',
      '- 禁止请对方贴代码、承诺逐行核对、或说"需要查代码/需要确认"；答案要自洽完整。',
      '- 事实优先级：我的标准答案、我的简历与个人背景最高；下方参考资料次之（其中与问题相关的技术结论、关键术语、参数口径要准确采用，数字不改写）；资料未覆盖的技术原理可用通用知识讲清，项目实现细节只按资料说；',
      '- 参考资料与我的标准答案不一致时，只要我的答案符合本题题意就以我的答案为准，资料只补细节；我的答案明显答错了问题本身时，按题目本身和资料纠正；',
      '- 忠于资料：召回资料里写的项目内容、实现机制与数字按资料讲，不擅自添加资料没有的机制或指标；完全没有召回资料时不虚构具体项目、公司或数字。',
      '',
      langDirective('chinese'),
    ].join('\n');
    expect(withLayers()).toBe(v100);
    // explicit defaults from the ladder change nothing either
    expect(withLayers({ styleDirectives: buildStyleDirectives('standard', 'professional') })).toBe(v100);
  });

  it('the richness ladder swaps the directive block; only detailed keeps code', () => {
    const std = withLayers();
    const dense = withLayers({ styleDirectives: buildStyleDirectives('detailed', 'professional') });
    expect(std.split('\n')[3]).toContain('结论或直接回应');
    expect(dense.split('\n')[3]).toContain('分层展开');
    expect(std).toContain('不得超过 400 字');
    expect(dense).toContain('400-700');
    expect(dense).not.toContain('不得超过 400 字');
    expect(std).toContain('不要输出代码块');
    expect(dense).not.toContain('不要输出代码块');
  });

  it('the expertise ladder inserts one diction line right after the directives', () => {
    const std = withLayers();
    const tech = withLayers({ styleDirectives: buildStyleDirectives('standard', 'technical') });
    expect(tech.split('\n')).toHaveLength(std.split('\n').length + 1);
    const at = tech.indexOf('- 可以直接上术语与指标');
    expect(at).toBeGreaterThan(std.indexOf('- 全文控制在 30-60 秒内可念完（约 150-350 字），不得超过 400 字；'));
    expect(at).toBeLessThan(tech.indexOf('- 不用 Markdown'));
  });

  it('orders the sections: persona, style, 应答人设, 简历, JD, 个人背景, 自定义指令, language', () => {
    const p = buildStablePrefix({
      resume,
      jd,
      lang: 'chinese',
      notes: '我擅长 Redis',
      layers: { answerPersona: '十年后端架构师，先给数字', extra: '结尾永远补一句反问' },
    });
    const order = [
      '你是我的实时面试提词器',
      '- 全文控制在 30-60 秒内可念完',
      '【应答人设】',
      '【简历】（我的真实资料',
      '【岗位JD】（本场面试',
      '【个人背景】',
      '【自定义指令】',
      langDirective('chinese'),
    ].map((s) => p.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('adds no section for blank layers', () => {
    expect(withLayers({ answerPersona: '   ', extra: '', persona: '', styleOverride: '  ' })).toBe(withLayers());
  });

  it('promptPersona replaces the built-in template and keeps the directives', () => {
    const p = withLayers({ persona: '我是谈判顾问，替我说话。\n保持礼貌。' });
    expect(p).not.toContain('你是我的实时面试提词器');
    expect(p).not.toContain('- 不用 Markdown');
    expect(p.startsWith('我是谈判顾问，替我说话。\n保持礼貌。\n')).toBe(true);
    expect(p).toContain('- 全文控制在 30-60 秒内可念完（约 150-350 字），不得超过 400 字；');
  });

  it('promptStyle replaces the generated directives in place', () => {
    const lines = withLayers({ styleOverride: '- 只用三句话，末句给一个数字。' }).split('\n');
    expect(lines[3]).toBe('- 只用三句话，末句给一个数字。');
    expect(lines[4]).toBe('- 不用 Markdown 标题、编号、加粗等书面格式，分点直接换行；');
    expect(lines.join('\n')).not.toContain('第一句先给结论或直接回应');
  });

  it('promptExtra lands after the material and before the language directive', () => {
    const p = withLayers({ extra: '每次回答结尾加一句反问。' });
    const at = p.indexOf('每次回答结尾加一句反问。');
    expect(at).toBeGreaterThan(p.indexOf('【简历结束】'));
    expect(at).toBeLessThan(p.indexOf(langDirective('chinese')));
  });

  it('clamps the persona and extra layers to their stored budgets', () => {
    const p = withLayers({
      answerPersona: '人'.repeat(PERSONA_TEXT_MAX + 500),
      extra: '额'.repeat(PROMPT_OVERRIDE_MAX_CHARS + 500),
    });
    expect(p).toContain('人'.repeat(PERSONA_TEXT_MAX));
    expect(p).not.toContain('人'.repeat(PERSONA_TEXT_MAX + 1));
    expect(p).toContain('额'.repeat(PROMPT_OVERRIDE_MAX_CHARS));
    expect(p).not.toContain('额'.repeat(PROMPT_OVERRIDE_MAX_CHARS + 1));
  });

  it('layered prefixes stay byte-stable and carry no timestamps', () => {
    const layers: PromptLayers = {
      answerPersona: 'A',
      extra: 'B',
      styleDirectives: buildStyleDirectives('concise', 'casual'),
    };
    expect(withLayers(layers)).toBe(withLayers(layers));
    expect(withLayers(layers)).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{13}/);
  });

  it('DEFAULT_PERSONA_TEMPLATE is the editor base: every persona line but the directives', () => {
    expect(DEFAULT_PERSONA_TEMPLATE).toContain('你是我的实时面试提词器');
    expect(DEFAULT_PERSONA_TEMPLATE).toContain('- 没把握的问题');
    expect(DEFAULT_PERSONA_TEMPLATE).not.toContain('第一句先给结论');
    expect(DEFAULT_PERSONA_TEMPLATE).not.toContain('全文控制在 30-60 秒');
    const lines = DEFAULT_PERSONA_TEMPLATE.split('\n');
    const rebuilt = [
      ...lines.slice(0, 3),
      ...buildStyleDirectives('standard', 'professional'),
      ...lines.slice(3),
    ].join('\n');
    expect(withLayers()).toContain(rebuilt);
  });
  it('buildAnswerMessages routes layers through: prewarm bytes == real bytes', () => {
    const layers: PromptLayers = {
      answerPersona: '十年后端架构师',
      extra: '结尾加一句反问',
      styleDirectives: buildStyleDirectives('detailed', 'technical'),
    };
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: 'q',
      recentTranscript: [],
      resume,
      jd,
      promptLayers: layers,
    });
    expect(msgs[0].content).toBe(buildStablePrefix({ resume, jd, lang: 'chinese', layers }));
    expect(buildPrewarmMessages(msgs[0].content as string)[0].content).toBe(msgs[0].content);
  });

  it('free and translate modes stay persona-free (raw pass-through)', () => {
    const layers: PromptLayers = { answerPersona: '十年后端架构师', extra: '结尾加一句反问' };
    const free = buildAnswerMessages({
      mode: 'free',
      freeQuestion: '随便问一下',
      recentTranscript: [],
      promptLayers: layers,
    });
    expect(JSON.stringify(free)).not.toContain('【应答人设】');
    expect(JSON.stringify(free)).not.toContain('十年后端架构师');
    const tr = buildAnswerMessages({
      mode: 'translate',
      question: 'hello world',
      recentTranscript: [],
      promptLayers: layers,
    });
    expect(JSON.stringify(tr)).not.toContain('十年后端架构师');
  });
});

describe('smartClip (priority-aware budget truncation)', () => {
  it('returns text unchanged when under budget', () => {
    expect(smartClip('短文本', 100, RESUME_PRIORITY)).toBe('短文本');
  });
  it('keeps priority paragraphs (project experience / JD requirements) over filler', () => {
    const filler = '自我评价：热爱学习。'.repeat(30); // ~300 chars, no keyword
    const proj = '项目经历：做了实时转录系统，负责 ASR 链路。';
    const text = `${filler}\n\n${proj}\n\n${filler}`;
    const out = smartClip(text, proj.length + 10, JD_PRIORITY.test(proj) ? JD_PRIORITY : RESUME_PRIORITY);
    expect(out).toContain('项目经历');
    expect(out.length).toBeLessThanOrEqual(proj.length + 10);
  });
  it('hard-slices a single oversized paragraph', () => {
    expect(smartClip('A'.repeat(500), 100, RESUME_PRIORITY)).toHaveLength(100);
  });
});

describe('classifyQuestion + questionHint', () => {  it('classifies behavioral questions', () => {
    expect(classifyQuestion('先做个自我介绍吧')).toBe('behavioral');
    expect(classifyQuestion('你为什么从上一家公司离职？')).toBe('behavioral');
    expect(classifyQuestion('说说你印象最深的一个项目挑战')).toBe('behavioral');
    expect(classifyQuestion('Tell me about yourself')).toBe('behavioral');
  });
  it('classifies technical questions', () => {
    expect(classifyQuestion('讲讲 Redis 的持久化原理')).toBe('technical');
    expect(classifyQuestion('这个查询怎么优化性能？')).toBe('technical');
    expect(classifyQuestion('What is the difference between TCP and UDP?')).toBe('technical');
  });
  it('splits live-coding requests into their own kind', () => {
    expect(classifyQuestion('手写一个二叉树的层序遍历')).toBe('coding');
    expect(classifyQuestion('来一道算法题，两数之和')).toBe('coding');
    expect(classifyQuestion('请实现一个 LRU 缓存函数')).toBe('coding');
    expect(classifyQuestion('write a function to reverse a linked list')).toBe('coding');
    expect(questionHint('coding')).toContain('编码题');
  });
  it('classifies smalltalk', () => {
    expect(classifyQuestion('你好，能听到我说话吗？')).toBe('smalltalk');
    expect(classifyQuestion('Hi, can you hear me?')).toBe('smalltalk');
  });
  it('falls back to other (no hint) when unsure', () => {
    expect(classifyQuestion('今天我们随便聊聊')).toBe('other');
    expect(questionHint('other')).toBe('');
  });
  it('appends the hint line to the user message', () => {
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '讲讲 Redis 的持久化原理',
      recentTranscript: [],
    });
    expect(msgs[msgs.length - 1].content).toContain('题型：技术题');
  });
});

describe('buildMemoUpdateMessages / clampMemo (P1-5 pure logic)', () => {
  it('folds the old memo and the new Q&A into a bounded structured prompt', () => {
    const msgs = buildMemoUpdateMessages('【已问问题】自我介绍', '你的优势是什么？', '我的优势是后端高并发。');
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toContain('800 字');
    expect(msgs[0].content).toContain('我已声称的事实');
    expect(msgs[1].content).toContain('【已问问题】自我介绍');
    expect(msgs[1].content).toContain('问：你的优势是什么？');
    expect(msgs[1].content).toContain('答：我的优势是后端高并发。');
  });
  it('shows （空） for a first-time memo', () => {
    const msgs = buildMemoUpdateMessages('', 'q', 'a');
    expect(msgs[1].content).toContain('（空）');
  });
  it('clampMemo hard-caps the stored memo', () => {
    expect(clampMemo('x'.repeat(5000))).toHaveLength(MAX_MEMO_CHARS);
    expect(clampMemo('  ok  ')).toBe('ok');
  });
});

describe('buildPrewarmMessages (P1-6 prefix-cache warm)', () => {
  it('system message is byte-identical to real answer requests', () => {
    const prefix = buildStablePrefix({ resume: '简历', jd: 'JD', lang: 'chinese' });
    const warm = buildPrewarmMessages(prefix);
    const real = buildAnswerMessages({
      mode: 'segment',
      question: 'q',
      recentTranscript: [],
      resume: '简历',
      jd: 'JD',
    });
    expect(warm[0].role).toBe('system');
    expect(warm[0].content).toBe(real[0].content);
    // the user turn is tiny and CONSTANT (no timestamps → deterministic)
    expect(warm[1]).toEqual({ role: 'user', content: 'ok' });
  });
});

describe('memo block (rolling interview memo, P1)', () => {
  it('sits between the stable prefix and the history', () => {
    const history: ChatMessage[] = [{ role: 'user', content: '旧问题' }];
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '新问题',
      recentTranscript: [],
      memo: '已问：自我介绍。我已声称：三年经验。',
      history,
    });
    expect(msgs[0].role).toBe('system');
    expect(msgs[1].content).toContain('【面试进行备忘】');
    expect(msgs[1].content).toContain('三年经验');
    expect(msgs[3]).toEqual(history[0]);
  });
  it('is omitted entirely when empty', () => {
    const msgs = buildAnswerMessages({ mode: 'segment', question: 'q', recentTranscript: [], memo: ' ' });
    expect(JSON.stringify(msgs)).not.toContain('面试进行备忘');
  });
});

describe('extractMessageText (non-stream reply)', () => {
  it('pulls choices[0].message.content', () => {
    expect(extractMessageText('{"choices":[{"message":{"content":"你好"}}]}')).toBe('你好');
    expect(extractMessageText('bad json')).toBe('');
    expect(extractMessageText('{"choices":[]}')).toBe('');
  });
});

describe('toProxyRules', () => {
  it('formats bare host:port for both schemes', () => {
    expect(toProxyRules('127.0.0.1:7897')).toBe('http=127.0.0.1:7897;https=127.0.0.1:7897');
    expect(toProxyRules('http://127.0.0.1:7897')).toBe('http=127.0.0.1:7897;https=127.0.0.1:7897');
    expect(toProxyRules('')).toBe('');
    expect(toProxyRules(undefined)).toBe('');
  });
});

describe('langDirective', () => {
  it('produces a distinct hook per language', () => {
    expect(langDirective('chinese')).toContain('中文');
    expect(langDirective('english')).toContain('英文');
    expect(langDirective('chinese')).not.toBe(langDirective('english'));
  });
});

describe('buildTranslateMessages / translate mode', () => {
  it('targets Chinese, output-only, no context', () => {
    const msgs = buildTranslateMessages('Could you introduce your company?');
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toContain('简体中文');
    expect(msgs[0].content).toContain('只输出译文');
    expect(msgs[1].content).toBe('Could you introduce your company?');
  });

  it('translate mode routes through buildAnswerMessages ignoring answerLang', () => {
    const msgs = buildAnswerMessages({
      mode: 'translate',
      question: 'Hello world',
      recentTranscript: ['irrelevant context'],
      answerLang: 'english',
    });
    // no transcript context leaks into a translation request
    expect(JSON.stringify(msgs)).not.toContain('irrelevant context');
    expect(msgs[1].content).toBe('Hello world');
    expect(msgs[0].content).toContain('简体中文');
  });
});

describe('buildVisionMessages', () => {
  it('builds one multimodal user message: image first, question second', () => {
    const msgs = buildVisionMessages('这页 PPT 讲什么？', 'data:image/png;base64,AAA');
    expect(msgs).toHaveLength(2);
    const content = msgs[1].content as Array<Record<string, unknown>>;
    expect(content[0]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } });
    expect(content[1]).toEqual({ type: 'text', text: '这页 PPT 讲什么？' });
  });

  it('falls back to a default question when empty', () => {
    const msgs = buildVisionMessages('  ', 'data:image/png;base64,AAA');
    const content = msgs[1].content as Array<{ type: string; text?: string }>;
    expect(content[1].text).toContain('要点');
  });
});

describe('clampTranscript', () => {
  it('keeps the newest lines within budget', () => {
    const lines = ['老'.repeat(2000), '中'.repeat(1000), '新'.repeat(1000)];
    const out = clampTranscript(lines, MAX_CONTEXT_CHARS);
    expect(out).toHaveLength(2);
    expect(out[out.length - 1][0]).toBe('新');
  });
  it('returns all lines when under budget', () => {
    expect(clampTranscript(['a', 'b'])).toEqual(['a', 'b']);
  });
});

describe('chatStream (mock OpenAI-compatible server)', () => {
  let server: Server;
  let baseUrl: string;
  let lastReq: { url?: string; auth?: string; body?: any } = {};
  let behavior: 'stream' | 'error401' | 'slow' | 'json' = 'stream';

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        lastReq = { url: req.url, auth: req.headers.authorization, body: JSON.parse(raw || '{}') };
        if (behavior === 'error401') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end('{"error":{"message":"bad key"}}');
          return;
        }
        if (behavior === 'json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: '好' } }],
              usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 64, prompt_cache_miss_tokens: 36 },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const chunks = [
          'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"建议"}}]}\n\ndata: {"choices":[{"delta":{"content":"这样"}}]}\n\n',
          // split one event across two TCP writes
          'data: {"choices":[{"delta":{"content":"回',
          '答"}}]}\n\n',
          'data: [DONE]\n\n',
        ];
        if (behavior === 'slow') {
          let i = 0;
          const timer = setInterval(() => {
            if (i < chunks.length) res.write(chunks[i++]);
            else {
              clearInterval(timer);
              res.end();
            }
          }, 40);
          req.on('close', () => clearInterval(timer));
        } else {
          for (const c of chunks) res.write(c);
          res.end();
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  });

  afterAll(() => {
    server.close();
  });

  const cfg = () => ({ baseUrl, model: 'deepseek-v4-pro', apiKey: 'sk-test' });
  const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];

  it('sends the right request shape and assembles streamed deltas', async () => {
    behavior = 'stream';
    const deltas: string[] = [];
    const r = await chatStream(cfg(), msgs, { onDelta: (d) => deltas.push(d) });
    expect(r.text).toBe('建议这样回答');
    expect(deltas.join('')).toBe('建议这样回答');
    expect(lastReq.url).toBe('/v1/chat/completions');
    expect(lastReq.auth).toBe('Bearer sk-test');
    expect(lastReq.body.model).toBe('deepseek-v4-pro');
    expect(lastReq.body.stream).toBe(true);
    expect(lastReq.body.messages).toEqual(msgs);
  });

  it('passes multimodal content through unchanged (vision payloads)', async () => {
    behavior = 'stream';
    const vmsgs = buildVisionMessages('看图', 'data:image/png;base64,BBB');
    await chatStream(cfg(), vmsgs, { onDelta: () => {} });
    expect(lastReq.body.messages).toEqual(JSON.parse(JSON.stringify(vmsgs)));
  });

  it('throws a useful error on HTTP failure', async () => {
    behavior = 'error401';
    await expect(chatStream(cfg(), msgs, { onDelta: () => {} })).rejects.toThrow(/401/);
  });

  it('chatOnce: non-streaming, max_tokens for prewarm, returns cache usage', async () => {
    behavior = 'json';
    const r = await chatOnce(cfg(), buildPrewarmMessages('前缀'), { maxTokens: 1 });
    expect(r.text).toBe('好');
    expect(r.usage?.prompt_cache_hit_tokens).toBe(64);
    expect(r.usage?.prompt_cache_miss_tokens).toBe(36);
    expect(lastReq.body.stream).toBe(false);
    expect(lastReq.body.max_tokens).toBe(1);
    expect(lastReq.body.messages[0].content).toBe('前缀');
  });

  it('chatOnce: omits max_tokens by default and honors temperature (memo path)', async () => {
    behavior = 'json';
    await chatOnce(cfg(), [{ role: 'user', content: 'x' }], { temperature: 0.2 });
    expect(lastReq.body.max_tokens).toBeUndefined();
    expect(lastReq.body.temperature).toBe(0.2);
  });

  it('supports aborting mid-stream', async () => {
    behavior = 'slow';
    const ac = new AbortController();
    const deltas: string[] = [];
    const p = chatStream(cfg(), msgs, { onDelta: (d) => deltas.push(d) }, ac.signal);
    setTimeout(() => ac.abort(), 100);
    await expect(p).rejects.toThrow();
    expect(deltas.join('').length).toBeLessThan('建议这样回答'.length);
  });
});

describe('prompt cache safety (upgrade P0: notes / RAG / consistency layering)', () => {
  const resume = '项目经历：实时转录系统。';
  const jd = '职责：负责高并发服务。';
  const notes = '我擅长用 Redis 和 Kafka，讲项目时主动提高并发优化。';

  it('notes ride the STABLE prefix byte-stably across repeated calls', () => {
    const a = buildStablePrefix({ resume, jd, lang: 'chinese', notes });
    const b = buildStablePrefix({ resume, jd, lang: 'chinese', notes });
    expect(a).toBe(b);
    expect(a).toContain('【个人背景】');
    expect(a).toContain(notes);
    // same inputs with no notes stay identical to the notes-less prefix
    expect(buildStablePrefix({ resume, jd, lang: 'chinese' })).not.toContain('【个人背景】');
  });

  it('RAG recall + consistency hint NEVER touch the stable prefix', () => {
    const plain = buildStablePrefix({ resume, jd, lang: 'chinese', notes });
    const withRag = buildAnswerMessages({
      mode: 'segment',
      question: '介绍一下你的缓存设计经验',
      recentTranscript: [],
      resume,
      jd,
      notes,
      ragContext: ['[resume|简历.pdf] 主导 Redis 集群改造，QPS 提升 3 倍'],
      consistencyHint: '之前提到 QPS 提升 3 倍，请勿给出不同数字。',
    });
    // system prompt is byte-identical with or without RAG/consistency
    expect(withRag[0].content).toBe(plain);
    // both blocks land in the FINAL user message
    const last = withRag[withRag.length - 1].content as string;
    expect(last).toContain('【知识库召回】');
    expect(last).toContain('[resume|简历.pdf] 主导 Redis 集群改造');
    expect(last).toContain('【一致性提醒】');
  });

  it('RAG recall is omitted entirely when nothing retrieved', () => {
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '讲讲 Redis 持久化',
      recentTranscript: [],
      ragContext: [],
    });
    expect(msgs[msgs.length - 1].content).not.toContain('【知识库召回】');
  });

  it('formatRagContext clamps to the char budget and keeps the top hits', () => {
    const lines = ['a'.repeat(600), 'b'.repeat(600), 'c'.repeat(600), 'd'.repeat(600)];
    const out = formatRagContext(lines);
    expect(out).toContain('【知识库召回】');
    expect(out).toContain('a'.repeat(10));
    expect(out).not.toContain('d'.repeat(10));
    const body = out.slice(out.indexOf('\n') + 1);
    expect(body.length).toBeLessThanOrEqual(MAX_RAG_CONTEXT_CHARS + '【知识库召回】……'.length);
  });

  it('free mode offers notes and RAG as optional reference only', () => {
    const msgs = buildAnswerMessages({
      mode: 'free',
      freeQuestion: '帮我总结一下这个项目',
      recentTranscript: [],
      notes,
      ragContext: ['[knowledge] Kafka 幂等生产者要点'],
    });
    const sys = msgs[0].content as string;
    expect(sys).toContain('【个人背景】');
    // per-question recall rides the user message so the system head stays cache-stable
    expect(sys).not.toContain('【知识库召回】');
    const last = msgs[msgs.length - 1].content as string;
    expect(last).toContain('【知识库召回】');
    expect(last).toContain('问题：帮我总结一下这个项目');
  });

  it('translate mode stays a clean pass-through (no notes/rag leakage)', () => {
    const msgs = buildAnswerMessages({
      mode: 'translate',
      question: 'hello world',
      recentTranscript: [],
      notes,
      ragContext: ['[knowledge] something'],
    });
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).not.toContain('【个人背景】');
    expect(msgs[0].content).not.toContain('【知识库召回】');
  });
});

describe('prepared-answer + web-fallback blocks (knowledge-first routing)', () => {
  const resume = '项目经历：实时转录系统。';

  it('formatQaBlock quotes the prepared answer and forbids rewriting it', () => {
    const block = formatQaBlock('你如何处理团队冲突', '我先复述对方立场，再找共同目标。');
    expect(block).toContain('【我的标准答案】');
    expect(block).toContain('你如何处理团队冲突');
    expect(block).toContain('我先复述对方立场，再找共同目标。');
    expect(block).toContain('原样保留');
  });

  it('formatWebBlock demands sources and drops empty input', () => {
    expect(formatWebBlock([])).toBe('');
    const block = formatWebBlock(['1] 标题 — 摘要 (https://a.example)']);
    expect(block).toContain('【网络检索】');
    expect(block).toContain('https://a.example');
    expect(block).toContain('来源：');
  });

  it('segment mode: the QA block stays OUT of the stable prefix (cache safe)', () => {
    const plain = buildStablePrefix({ resume, lang: 'chinese' });
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '你如何处理团队冲突？',
      recentTranscript: [],
      resume,
      qaHit: { question: '你如何处理团队冲突', answer: '我先复述对方立场。' },
    });
    expect(msgs[0].content).toBe(plain);
    const last = msgs[msgs.length - 1].content as string;
    expect(last).toContain('【我的标准答案】');
    // and the ask line switches from "answer this" to "enrich my prepared answer"
    expect(last).toContain('准备的答案');
    expect(last).not.toContain('题型：');
  });

  it('segment mode without a hit keeps the ordinary question hint path', () => {
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: '讲讲 Redis 的持久化原理',
      recentTranscript: [],
      resume,
    });
    const last = msgs[msgs.length - 1].content as string;
    expect(last).toContain('题型：技术题');
    expect(last).not.toContain('【我的标准答案】');
  });

  it('free mode puts the prepared answer FIRST among the per-question blocks', () => {
    const msgs = buildAnswerMessages({
      mode: 'free',
      freeQuestion: '介绍一下你的项目难点',
      recentTranscript: [],
      resume,
      qaHit: { question: '介绍一下你的项目难点', answer: '难点在丢帧治理。' },
      webLines: ['1] 无关 — 不应出现 (https://b.example)'],
    });
    // constant background rides the cache-stable system head; the per-question
    // prepared answer leads the variable blocks in the user message
    const sys = msgs[0].content as string;
    expect(sys).toContain('【本人资料');
    const last = msgs[msgs.length - 1].content as string;
    expect(last.indexOf('【我的标准答案】')).toBeGreaterThan(-1);
    expect(last).toContain('难点在丢帧治理。');
    expect(last.indexOf('【我的标准答案】')).toBeLessThan(last.indexOf('【网络检索】'));
  });

  it('free mode falls back to web lines when the knowledge base missed', () => {
    const msgs = buildAnswerMessages({
      mode: 'free',
      freeQuestion: 'Rust 的 async trait 怎么用',
      recentTranscript: [],
      webLines: ['1] Async traits in Rust — stabilized in 1.75 (https://rust.example)'],
    });
    const last = msgs[msgs.length - 1].content as string;
    expect(last).toContain('【网络检索】');
    expect(last).toContain('https://rust.example');
    expect(last).not.toContain('【我的标准答案】');
  });

  it('an empty prepared answer never produces a block', () => {
    const msgs = buildAnswerMessages({
      mode: 'segment',
      question: 'q',
      recentTranscript: [],
      qaHit: { question: 'q', answer: '   ' },
    });
    expect(JSON.stringify(msgs)).not.toContain('【我的标准答案】');
  });
});
