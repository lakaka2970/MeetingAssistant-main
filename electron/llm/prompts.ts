/**
 * Prompt construction for meeting/interview answering (pure logic, TDD).
 * R4: (a) manual — answer THIS sentence; (b) continuous — advise on recent
 * speech; (c) free — ask over the conversation; (d) translate — translate a
 * line to Chinese. Answer language (zh/en) is a runtime prompt hook.
 *
 * v2 (2026-07-10): cache-friendly three-layer layout —
 *   stable prefix  = persona + style directives + 【应答人设】 + 【简历】
 *                    + 【岗位JD】 + 【个人背景】 + 【自定义指令】 + lang directive
 *                    (BYTE-STABLE across requests → DeepSeek prefix cache)
 *   slow state     = 【面试备忘】memo (updated every few turns)
 *   fast context   = history turns + recent transcript + this question + hint
 * v1.0.1 (2026-09-24): the prefix's editable layers — see {@link PromptLayers}.
 */
import type { ChatMessage } from './adapter';
import { classifyQuestion, isLikelyQuestion, type QuestionKind } from '../../shared/textHeuristics';
import type { TierPlan } from '../../shared/ragTiers';
import { PERSONA_TEXT_MAX, PROMPT_OVERRIDE_MAX_CHARS } from '../../shared/personas';
import {
  DEFAULT_PERSONA_HEAD,
  DEFAULT_PERSONA_TAIL,
  DEFAULT_STYLE_DIRECTIVES,
} from '../../shared/promptLayers';
import {
  buildStyleDirectives,
  DEFAULT_EXPERTISE,
  DEFAULT_RICHNESS,
  type AnswerExpertise,
  type AnswerRichness,
} from '../../shared/answerStyle';

export { isLikelyQuestion, classifyQuestion };

export const MAX_CONTEXT_CHARS = 2400;

/**
 * 回答口吻（两种模式共用，字节稳定）：以本人掌握的知识直接作答。
 * 面试场景里"依据你项目资料""把函数贴出来我逐行核对""需要查代码"这类话
 * 既暴露检索机制、又把核对工作推给用户，一律禁止；不确定细节直接省略。
 */
export const ANSWER_VOICE_DIRECTIVES = [
  '- 把下方提供的资料当作你早已熟悉的积累，用你自己的话自然、自信、口语化地讲出来；',
  '- 禁止出现"知识库、资料、检索、召回、依据你项目资料、根据文档"等来源性措辞；',
  '- 禁止请对方贴代码、承诺逐行核对、或说"需要查代码/需要确认"；答案要自洽完整。',
];

/**
 * 事实来源三层优先级 + 冲突裁决（2026-12-23 重构）。
 * 旧版三方打架：VOICE 说「以本人已掌握的知识作答」（不用资料）、TAIL 说「只能用简历」
 * （排斥知识库里的项目资料）、ragAsk 说「资料为准」（面经和备答抢优先级）；且
 * 「数字机制不得省略」逼着模型把 2000 字召回全塞回答，撞上限截断。
 */
export const ANSWER_FAITHFULNESS_DIRECTIVES = [
  '- 事实优先级：我的标准答案、我的简历与个人背景最高；下方参考资料次之（其中与问题相关的技术结论、关键术语、参数口径要准确采用，数字不改写）；资料未覆盖的技术原理可用通用知识讲清，项目实现细节只按资料说；',
  '- 参考资料与我的标准答案不一致时，只要我的答案符合本题题意就以我的答案为准，资料只补细节；我的答案明显答错了问题本身时，按题目本身和资料纠正；',
  '- 忠于资料：召回资料里写的项目内容、实现机制与数字按资料讲，不擅自添加资料没有的机制或指标；完全没有召回资料时不虚构具体项目、公司或数字。',
];

/**
 * History is the main prefill growth source, but a blind "last N × 500 chars"
 * cut can sever a follow-up from its antecedent. Keep a TOTAL char budget and
 * walk newest-first so the most recent turn(s) stay intact (a follow-up almost
 * always refers to the immediately preceding answer); older turns drop off.
 * Any single message is capped so one essay cannot eat the whole budget.
 */
const HISTORY_TOTAL_CHARS = 2400;
const HISTORY_MSG_CAP = 1500;
export function clampHistory(history?: ChatMessage[]): ChatMessage[] {
  const h = history ?? [];
  const out: ChatMessage[] = [];
  let used = 0;
  for (let i = h.length - 1; i >= 0; i--) {
    const m = h[i];
    let content = m.content;
    if (typeof content === 'string' && content.length > HISTORY_MSG_CAP) {
      content = `${content.slice(0, HISTORY_MSG_CAP)}…（略）`;
    }
    const len = typeof content === 'string' ? content.length : 0;
    if (out.length && used + len > HISTORY_TOTAL_CHARS) break;
    out.unshift({ ...m, content });
    used += len;
  }
  return out;
}

/**
 * Conversational query expansion for retrieval. A short anaphoric follow-up
 * ("那弱计数呢？"/"它安全吗") retrieves poorly on its own; append the previous
 * user question so the lexical/dense channels see the real topic. Standalone
 * questions are left untouched to avoid polluting precision. The prompt still
 * shows the original question — only the retrieval query is expanded.
 */
const FOLLOW_UP_MARK = /(它|这个|那个|后者|前者|上面|刚才|上述)|^那|呢[？?]?$/;
export function retrievalQuery(q: string, history?: ChatMessage[]): string {
  const t = q.trim();
  if (!FOLLOW_UP_MARK.test(t)) return t;
  const h = history ?? [];
  for (let i = h.length - 1; i >= 0; i--) {
    if (h[i].role !== 'user' || typeof h[i].content !== 'string') continue;
    // Free-mode user turns carry reference blocks around "问题：<q>" (before it
    // in single-turn, after it in multi-turn). Extract only the question LINE —
    // a greedy replace let the rule line and recalled chunks leak into the
    // retrieval query (measured 2026-12-23).
    const raw = h[i].content as string;
    const m = raw.match(/(?:^|\n)问题：([^\n]+)/);
    const prev = (m ? m[1] : raw).trim();
    if (prev && prev !== t) return `${t} ${prev}`.slice(0, 200);
  }
  return t;
}

export type AnswerLang = 'chinese' | 'english';

/** The prompt hook that steers DeepSeek's reply language (R: 模式选择). */
export function langDirective(lang: AnswerLang): string {
  return lang === 'english'
    ? '- 用【英文】输出我要念的话；必要时在最后附一句极简中文备注。'
    : '- 用【中文】输出。';
}

/** one override layer as prompt lines; '' / whitespace-only → no lines */
function layerLines(text: string | undefined): string[] {
  return (text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** total injected background budget; keeps prompts bounded regardless of size */
export const MAX_BACKGROUND_CHARS = 8000;
/** when both slots are present the resume gets the bigger share */
export const RESUME_BUDGET = 5000;
export const JD_BUDGET = MAX_BACKGROUND_CHARS - RESUME_BUDGET;

/** resume: keep project/work-experience sections when over budget */
export const RESUME_PRIORITY =
  /(项目|经历|经验|工作|实习|成果|职责|Project|Experience|Work|Achievement)/i;
/** JD: keep responsibilities/requirements sections when over budget */
export const JD_PRIORITY =
  /(职责|要求|责任|任职|资格|技能|优先|加分|Responsibilit|Requirement|Qualification|Skill)/i;

/**
 * Deterministic budget clip that prefers paragraphs matching `priority`
 * (e.g. a resume's project experience, a JD's requirements) instead of a
 * blind head-truncation. Output order stays the original document order.
 */
export function smartClip(text: string, budget: number, priority: RegExp): string {
  const t = text.trim();
  if (t.length <= budget) return t;
  const paras = t.split(/\n{2,}/);
  const picked = new Set<number>();
  let used = 0;
  const tryTake = (i: number) => {
    if (picked.has(i)) return;
    const cost = paras[i].length + 2; // + join separator
    if (used + cost > budget) return;
    picked.add(i);
    used += cost;
  };
  for (let i = 0; i < paras.length; i++) if (priority.test(paras[i])) tryTake(i);
  for (let i = 0; i < paras.length; i++) tryTake(i);
  if (picked.size === 0) return t.slice(0, budget); // one giant paragraph
  return paras
    .map((p, i) => (picked.has(i) ? p : null))
    .filter((p): p is string => p !== null)
    .join('\n\n');
}

/**
 * The settings-derived layers folded into the stable prefix (v1.0.1). Every
 * layer changes only when the user changes a setting, so it may ride the
 * byte-stable prefix; per-question content (RAG / prepared answer / web / memo)
 * must stay in the fast context.
 */
export interface PromptLayers {
  /** 高级设置·基础人设模板 override; '' = the built-in teleprompter persona */
  persona?: string;
  /** 高级设置·风格指令 override; '' = the generated {@link PromptLayers.styleDirectives} */
  styleOverride?: string;
  /** `shared/answerStyle#buildStyleDirectives` of the chosen richness / expertise */
  styleDirectives?: string[];
  /** 【应答人设】 — text of the selected persona-library entry */
  answerPersona?: string;
  /** 【自定义指令】 — free-form user instruction, wins over the layers above */
  extra?: string;
}

export interface StablePrefixInput {
  resume?: string;
  jd?: string;
  lang: AnswerLang;
  notes?: string;
  layers?: PromptLayers;
}

/**
 * The BYTE-STABLE system prompt: persona + style directives + 应答人设 +
 * 【简历】 + 【岗位JD】 + 【个人背景】 + 自定义指令 + language directive. Same
 * inputs MUST yield the identical string (no timestamps / randomness) — the LLM
 * prewarm request and every real request share this prefix so the provider's
 * prefix cache (DeepSeek 0.1x pricing + faster prefill) hits. Notes sit here
 * (they change rarely) while RAG recall is per-question and therefore belongs
 * to the FAST context below — injecting it here would invalidate the cache on
 * every question.
 */
export function buildStablePrefix(input: StablePrefixInput): string {
  const layers = input.layers ?? {};
  const override = layerLines(layers.styleOverride);
  const style = override.length ? override : (layers.styleDirectives ?? DEFAULT_STYLE_DIRECTIVES);
  const persona = layerLines(layers.persona);
  const parts = persona.length
    ? [...persona, ...style]
    : [...DEFAULT_PERSONA_HEAD, ...style, ...DEFAULT_PERSONA_TAIL];

  const ap = (layers.answerPersona ?? '').trim();
  if (ap) {
    parts.push(
      '',
      '【应答人设】（本场面试我要扮演的设定，口吻、立场与详略以它为准，但不编造经历）',
      ap.slice(0, PERSONA_TEXT_MAX),
      '【应答人设结束】',
    );
  }

  const r = (input.resume ?? '').trim();
  const j = (input.jd ?? '').trim();
  if (r) {
    parts.push(
      '',
      '【简历】（我的真实资料，回答只能基于此）',
      smartClip(r, j ? RESUME_BUDGET : MAX_BACKGROUND_CHARS, RESUME_PRIORITY),
      '【简历结束】',
    );
  }
  if (j) {
    parts.push(
      '',
      '【岗位JD】（本场面试针对的职位，回答向它贴合）',
      smartClip(j, r ? JD_BUDGET : MAX_BACKGROUND_CHARS, JD_PRIORITY),
      '【岗位JD结束】',
    );
  }
  const n = (input.notes ?? '').trim();
  if (n) {
    parts.push(
      '',
      '【个人背景】（我补充的个性化信息，与简历冲突时以这里为准）',
      n.slice(0, MAX_NOTES_PROMPT_CHARS),
      '【个人背景结束】',
    );
  }
  const extra = (layers.extra ?? '').trim();
  if (extra) {
    parts.push(
      '',
      '【自定义指令】（我追加的要求，与其它指令冲突时以这里为准）',
      extra.slice(0, PROMPT_OVERRIDE_MAX_CHARS),
      '【自定义指令结束】',
    );
  }
  parts.push('', ...ANSWER_VOICE_DIRECTIVES);
  parts.push(...ANSWER_FAITHFULNESS_DIRECTIVES);
  parts.push('', langDirective(input.lang));
  return parts.join('\n');
}

/** custom notes ride the stable prefix; bounded so they cannot blow context */
export const MAX_NOTES_PROMPT_CHARS = 4000;
/** RAG recall block budget in the fast context (chars) */
export const MAX_RAG_CONTEXT_CHARS = 2000;
/**
 * Shortest clipped tail worth keeping. Below this a truncated line is a fragment
 * that costs tokens without saying anything, so the block stops instead.
 */
const MIN_RAG_LINE_CHARS = 80;

/** a prepared answer is quoted in full up to this size (it is the payload) */
export const MAX_QA_ANSWER_CHARS = 4000;

/**
 * The prepared-answer block (knowledge-base Q&A direct hit). The user wrote
 * this answer themselves, so it is authoritative: the model keeps every fact
 * and only enriches the wording. It rides the FAST context (per-question) —
 * putting it in the stable prefix would break the provider's prefix cache on
 * every different question.
 */
export function formatQaBlock(
  question: string,
  answer: string,
  hasDocs = false,
  docsAuthoritative = true,
): string {
  return [
    `【我的标准答案】（知识库命中「${question.trim().slice(0, 120)}」，这是我提前准备的答案）`,
    answer.trim().slice(0, MAX_QA_ANSWER_CHARS),
    ...(hasDocs
      ? [
          '—— 要求：这是我提前准备的参考答案，可作为要点与表达框架；',
          // KB-1: material we are not confident about must not outrank an answer
          // the user wrote themselves — "defer to the docs" would do exactly that
          docsAuthoritative
            ? '   资料用来补充我未写到的技术细节；若两者数字或结论不一致，只要我的答案符合本题题意就以我的答案为准；'
            : '   只有资料确实对得上时才用它补充细节；资料与我的答案不一致时以我的答案为准；',
          '   资料没写到的细节不要编造。',
        ]
      : [
          '—— 要求：其中的人物、数字、项目、结论必须原样保留、不得改写或质疑；',
          '   在此基础上把它充实成我可以照着念的完整回答：补足一两个支撑细节、让前后衔接自然；',
          '   不要新增我没准备的事实，也不要把原文另抄一遍后再接一段。',
        ]),
  ].join('\n');
}

/**
 * The web-search block (knowledge-base miss fallback). Only used when nothing
 * in the KB answered, so the model has no local basis: it must stay inside the
 * retrieved material and name where it came from.
 */
export function formatWebBlock(lines: string[]): string {
  const body = lines.map((l) => l.trim()).filter(Boolean);
  if (!body.length) return '';
  return [
    '【网络检索】（我的知识库里没有相关内容，以下是刚检索到的网页摘要，回答必须以它们为准）',
    ...body,
    '—— 要求：只讲检索材料支持的内容，没把握的地方直接说没把握；',
    '   最后用一行「来源：」列出最关键的 1-3 个链接。',
  ].join('\n');
}

/** one advisory line appended to the user message; '' when unknown */
/**
 * Per-kind hint tuned to the active length rung. Old hints contradicted the
 * style ladder (coding said "直接给代码或伪代码" while concise/standard forbid
 * code blocks; behavioral forced full STAR into ≤400-char answers).
 */
export function questionHint(kind: QuestionKind, richness: AnswerRichness = DEFAULT_RICHNESS): string {
  switch (kind) {
    case 'behavioral':
      return richness === 'detailed'
        ? '（题型：行为/经历题——按背景→我做了什么→结果的顺序展开，讲资料里的真实项目，不虚构公司数字）'
        : '（题型：行为/经历题——一句结论加 2-3 个要点讲清我做了什么和结果，讲资料里的真实项目，篇幅服从上面的限制）';
    case 'coding':
      return richness === 'detailed'
        ? '（题型：编码题——先一句思路，再给精炼核心代码或伪代码并配一句复杂度说明，篇幅服从上面的限制）'
        : '（题型：编码题——先一句思路，再用口语讲清关键步骤与边界，不贴代码块，篇幅服从上面的限制）';
    case 'technical':
      return '（题型：技术题——先一句结论再给关键点，资料对得上的术语与参数准确用上）';
    case 'smalltalk':
      return '（题型：寒暄/暖场——一两句自然简短的回应即可，不用展开）';
    default:
      return '';
  }
}

// ---------- P1-5: rolling interview memo (consistency > compression) ----------

/** hard bound on the stored memo (prompt asks for ≤800, clamp defends) */
export const MAX_MEMO_CHARS = 1000;

export function clampMemo(text: string): string {
  const t = text.trim();
  return t.length > MAX_MEMO_CHARS ? t.slice(0, MAX_MEMO_CHARS) : t;
}

/**
 * Fold one finished Q&A into the rolling memo (async, off the critical path).
 * The memo keeps the interview self-consistent: what was asked, what I have
 * claimed as fact, what the interviewer cares about.
 */
export function buildMemoUpdateMessages(oldMemo: string, question: string, answer: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [
        '你是面试会话的备忘维护器。把新一轮问答合并进备忘，输出更新后的完整备忘。',
        '备忘不超过 800 字，固定四节（无内容的节保留标题写「无」）：',
        '【已问问题】每题一行，最新在最后',
        '【我已声称的事实】数字、经历、立场——后续回答绝不能与之矛盾',
        '【面试官关注点】从提问推断',
        '【注意事项】答得不稳的点、需要圆回来的坑',
        '合并去重；超长时优先丢最旧的已问问题。只输出备忘本身，不要任何解释。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `【当前备忘】\n${oldMemo.trim() || '（空）'}\n\n【新一轮问答】\n问：${question.trim()}\n答：${answer.trim()}`,
    },
  ];
}

// ---------- P1-6: prefix-cache prewarm ----------

/**
 * The prewarm request: system prompt byte-identical to real answer requests
 * (that's the whole point — DeepSeek caches the common token prefix), plus a
 * constant one-word user turn; max_tokens=1 upstream, reply discarded.
 */
export function buildPrewarmMessages(stablePrefix: string): ChatMessage[] {
  return [
    { role: 'system', content: stablePrefix },
    { role: 'user', content: 'ok' },
  ];
}

export interface AnswerPromptInput {
  /** the sentence to answer (segment/continuous) or the text to translate */
  question?: string;
  /** recent transcript lines, oldest first */
  recentTranscript: string[];
  /** speaker per line ('them' = interviewer, 'me' = user); optional for legacy callers */
  recentSpeakers?: string[];
  mode: 'segment' | 'continuous' | 'free' | 'translate';
  /** free-form user question (mode === 'free') */
  freeQuestion?: string;
  /** reply language for segment/continuous/free (default chinese) */
  answerLang?: AnswerLang;
  /** 篇幅档位（free 模式也生效；此前 free 跳过风格层导致标准档输出详细级长文） */
  richness?: AnswerRichness;
  expertise?: AnswerExpertise;
  /** prior Q&A turns for a coherent session (oldest first) */
  history?: ChatMessage[];
  /** resume slot (双槽资料); falls back to `background` */
  resume?: string;
  /** job-description slot (双槽资料) */
  jd?: string;
  /** legacy single-slot KB / global default — treated as resume material */
  background?: string;
  /** rolling interview memo (P1) — slow-changing block, its own message */
  memo?: string;
  /** L2 personal notes — ride the STABLE prefix (upgrade P0) */
  notes?: string;
  /** v1.0.1 settings-derived prompt layers; segment/continuous only */
  promptLayers?: PromptLayers;
  /** L3 RAG recall lines, already formatted, most relevant first (upgrade P0) */
  ragContext?: string[];
  /** recalled blocks whose figures are not settled — see {@link formatRagContext} */
  ragConflicts?: string[];
  /**
   * KB-1 confidence tier for the recall block: how much of it may be injected
   * and how strongly it may be worded. Absent = authoritative at full budget,
   * which is what every pre-KB-1 caller meant.
   */
  ragTier?: TierPlan;
  /**
   * Prepared-answer direct hit from the knowledge base: reference material the
   * model may build on (see {@link formatQaBlock}); never shown as its own block.
   */
  qaHit?: { question: string; answer: string };
  /** web-search summary lines (KB-miss fallback) — see {@link formatWebBlock} */
  webLines?: string[];
  /** consistency conflict warnings (upgrade P3) — fast context, advisory */
  consistencyHint?: string;
  /** matched /trigger skill directive (upgrade P3, free mode only) */
  skillInstruction?: string;
}

/** how strongly the recall block may be worded (KB-1, shared/ragTiers.ts) */
export interface RagBlockStyle {
  wording?: 'authoritative' | 'advisory' | 'none';
  /** char budget for the block body; 0 = inject nothing */
  budgetChars?: number;
}

/**
 * Format the RAG recall block for the fast context; '' when nothing hit.
 *
 * `conflicts` names the recalled blocks that carry an unresolved-figure marker
 * (⚠ / 口径 / 待核). This is not decoration: in the interview KB the same metric
 * legitimately has two numbers in different files, and a retrieval that happens
 * to return only the stale one would have the candidate read a figure they have
 * already judged wrong — to an interviewer who has the report in front of them.
 * Forcing both out loud converts a silent error into a stated uncertainty.
 *
 * `style` is the KB-1 tier. The header line is where the damage used to happen:
 * a topic-adjacent block was introduced as 「以此为准」, an instruction to state
 * it as fact. The advisory wording asks the model to use it only where it
 * actually lines up — and names sources without demanding both figures be read
 * out, because a block we are not sure about should not force a long answer.
 */
export function formatRagContext(
  lines: string[],
  conflicts: string[] = [],
  style: RagBlockStyle = {},
): string {
  const wording = style.wording ?? 'authoritative';
  const budget = style.budgetChars ?? MAX_RAG_CONTEXT_CHARS;
  if (wording === 'none' || budget <= 0) return '';
  const picked: string[] = [];
  let used = 0;
  for (const line of lines) {
    const l = line.trim();
    if (!l) continue;
    const room = budget - used;
    if (room <= 0) break;
    if (l.length <= room) {
      picked.push(l);
      used += l.length + 1;
      continue;
    }
    // Stopping here is fine as long as SOMETHING was injected. When nothing was,
    // the block came back '' while the tier still said `weak` with hits present
    // — so the caller believed material had been retrieved and skipped the web
    // fallback, and the user got neither. That happens whenever the first KB
    // chunk alone exceeds a small budget (dense chunks are ≤300 chars, but
    // pre-chunked KB and summary records are arbitrarily long), so only that
    // case clips; a partial tail appended to an already-useful block would just
    // be mid-sentence noise.
    if (!picked.length && room >= MIN_RAG_LINE_CHARS) picked.push(`${l.slice(0, room - 1)}…`);
    break;
  }
  if (!picked.length) return '';
  const advisory = wording === 'advisory';
  const warn = conflicts.length
    ? advisory
      ? `\n【注意出处】以下材料可能对同一事实给出不同数字：${conflicts.join('、')}。采用其中任一数字时说明它出自哪一份。`
      : `\n【口径未定】以下出处对同一数字/事实存在不一致口径：${conflicts.join('、')}。\n` +
        '必须把各口径及其出处分别说出、并说明以哪个为准及依据；不得只挑一个念，也不得自行折中或编造第三个数字。' +
        '若被追问，直接承认存在两个口径并给出核对方式。'
    : '';
  const header = advisory
    ? '【知识库召回】（可能相关：[资料|…] 为一般资料，[参考题集|…] 为面经题库素材；仅在确实对得上时采用，不硬套成事实）'
    : '【知识库召回】（我导入的资料：[资料|…] 为一般资料，[参考题集|…] 为面经题库素材；技术细节以此为准，但优先级低于上方「我的标准答案」与简历/个人背景，冲突时按标准答案裁决；不添加资料没有的机制与指标）';
  return `${header}\n${picked.join('\n')}${warn}`;
}

/** Keep the most recent lines within the char budget (oldest dropped first). */
export function clampTranscript(lines: string[], maxChars = MAX_CONTEXT_CHARS): string[] {
  const out: string[] = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const len = lines[i].length + 1;
    if (total + len > maxChars) break;
    out.unshift(lines[i]);
    total += len;
  }
  return out;
}

/** independent (non-anaphoric) questions need far less surrounding transcript */
export const FOCUSED_TRANSCRIPT_CHARS = 1200;

/**
 * Transcript block with explicit speaker labels when known. Mixing my own
 * words and the interviewer's without labels made models attribute my previous
 * claim to the interviewer (or answer a line I said instead of their question).
 */
export function formatTranscriptContext(lines: string[], speakers?: string[]): string {
  if (!lines.length) return '【最近的对话转录】（暂无）';
  if (speakers && speakers.length === lines.length) {
    const body = lines.map((t, i) => `${speakers[i] === 'me' ? '我' : '面试官'}：${t}`).join('\n');
    return `【最近的对话转录】（「面试官」＝对方说的，「我」＝我前面说的）\n${body}`;
  }
  return `【最近的对话转录】\n${lines.join('\n')}`;
}

/**
 * Translate a transcript line to Chinese (R: 翻译功能). Fixed target = 中文,
 * output only the translation. If the text is already Chinese the model
 * simply echoes it.
 */
export function buildTranslateMessages(text: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content:
        '你是翻译引擎。把用户给的整段文本翻译成【简体中文】。只输出译文本身，不要加引号、不要解释、不要复述原文；若原文已是中文则原样返回。',
    },
    { role: 'user', content: text.trim() },
  ];
}

/** R5: screenshot Q&A — one multimodal user message for a vision model. */
export function buildVisionMessages(  question: string,
  imageDataUrl: string,
  background?: string,
): ChatMessage[] {  const bg = (background ?? '').trim();
  const sys =
    '你是会议助手。用户发来一张屏幕截图（通常是对方共享的 PPT/文档或一道题目）。用中文简明回答用户关于截图的问题；若是提问/题目，给出用户可以直接说的回答要点或解题思路。' +
    (bg
      ? `\n\n===== 本人资料与知识库（作答时优先采用） =====\n${bg.slice(0, MAX_BACKGROUND_CHARS)}\n===== 资料结束 =====`
      : '');
  return [
    {
      role: 'system',
      content: sys,
    },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: imageDataUrl } },
        { type: 'text', text: question.trim() || '解读这页内容的要点，并给出我应该怎么回应的建议。' },
      ],
    },
  ];
}

/**
 * upgrade P2: OCR prefilter path — a text-rich region screenshot answered by
 * the FAST TEXT model from the extracted OCR text (no vision round-trip).
 * Streamable, unlike buildVisionMessages.
 */
export function buildOcrAnswerMessages(
  ocrText: string,
  question: string,
  background?: string,
): ChatMessage[] {
  const bg = (background ?? '').trim();
  const sys =
    '你是屏幕内容助手。用户框选了屏幕上一块区域，下面是这块区域 OCR 提取出的文本。基于这些文本回答用户的问题；若文本是一道题，给出可直接口述的解题思路或答案。' +
    'OCR 文本可能不完整或有识别错误：缺失处按上下文合理推断，但不编造与文本无关的内容。' +
    (bg
      ? `\n\n===== 本人资料与知识库（作答时优先采用） =====\n${bg.slice(0, MAX_BACKGROUND_CHARS)}\n===== 资料结束 =====`
      : '');
  const q = question.trim();
  return [
    { role: 'system', content: sys },
    {
      role: 'user',
      content: `${q ? `【我的问题】\n${q}\n\n` : ''}【框选区域的 OCR 文本】\n${ocrText.slice(0, 4000)}\n\n${
        q ? '请回答上面的问题。' : '解读这段内容的要点，并给出我应该怎么回应的建议。'
      }`,
    },
  ];
}

/**
 * History is for reference resolution only. Measured 2026-12-23: a behavioural
 * question ("介绍一下你做过最有挑战的项目") asked right after a Redis question
 * came back as an essay on RDB/AOF, because the prior turns were in the prompt
 * and nothing told the model they were off-limits.
 *
 * Per-question, so it rides the fast context (the last user message) and never
 * the byte-stable prefix — see the prefix-cache rule in buildAnswerMessages.
 */
export const HISTORY_USE_LINE =
  '【本题优先】只回答上面这个新问题；它与上一题话题无关时，不要继续或复述上一题的内容，也不要沿用历史里的技术细节。';

/**
 * Ungrounded private-parameter guardrail (live blind-eval finding 2026-12-24).
 *
 * `behavioralGuard` below only covers classifyQuestion === 'behavioral', so a
 * technical follow-up asking for project parameters ("正式环境超时与心跳口径是多少")
 * with no retrieved QA/RAG and no web hits fell through to a bare "直接给出我可以
 * 照着念的回答" and occasionally invented private figures even when clean numbers
 * sat earlier in history.
 *
 * Scoped by BOTH a private-context marker AND a parameter-ask marker so general
 * CS questions ("TCP TIME_WAIT 持续多久", "线程池核心参数怎么设置") are never
 * pushed into refusal mode. Injected into the per-turn user message only so the
 * byte-stable system prefix (KV prefix cache) is untouched.
 */
export const UNGROUNDED_PARAM_GUARD_TAG = '【私有参数护栏】';
export const HISTORY_REF_FOLLOW_LINE =
  '【承接上文】本题在追问前文已讨论过的口径或参数，请承接并引用历史中的相关结论与数字作答，不要拒答。';
const PRIVATE_PARAM_SCOPE_RE =
  /(我们|咱们|刚才|上一轮|前面确认|再确认|确认一遍|定稿|最终|评审|简历|承诺|正式口径|正式环境|正式策略|对外口径|汇报口径|SLA|内部指标|线上|项目里|我的项目|准数|准确数值|准确口径|报一下|直接报)/i;
const PRIVATE_PARAM_ASK_RE =
  /(多少|几(?:个|次|条|毫秒|秒|分钟|小时|天)|参数|阈值|上限|下限|指标|间隔|超时|比例|并发|数值|口径|编号|时限|宽限期|窗口|周期|采样率|吞吐|延迟|时延|压缩比|成功率|可用性|重试|保留|留存)/;

export function isPrivateParamQuery(text: string): boolean {
  const t = (text ?? '').trim();
  return !!t && PRIVATE_PARAM_SCOPE_RE.test(t) && PRIVATE_PARAM_ASK_RE.test(t);
}

export function buildUngroundedParamGuard(question: string, hasHistory: boolean): string {
  if (!isPrivateParamQuery(question)) return '';
  const rule = hasHistory
    ? '上方历史就是本题的可用依据：若历史里已有明确一致的数字（阈值、次数、间隔、指标、时限、编号等），直接照抄原数值与单位作答，不要因未检索到资料块而拒答或称没有记录；不改动数字，也不添加历史里没有的新阈值、时限或顺延机制。只有历史确实未给出该数字或前后矛盾时，才说明具体数值需以项目文档/评审记录为准并给通用思路，严禁编造具体数字。'
    : '本轮未检索到可核实的项目资料，历史中也无可引用的已确认口径。涉及本项目私有数值、比例、时限或编号时，严禁编造或凭印象给数：坦诚说明需以项目文档/压测记录为准，并给出不依赖具体私有数字的通用思路。';
  return `${UNGROUNDED_PARAM_GUARD_TAG}${rule}通用技术原理题不受此限，正常作答。`;
}

export function buildAnswerMessages(input: AnswerPromptInput): ChatMessage[] {
  if (input.mode === 'translate') {
    return buildTranslateMessages(input.question ?? '');
  }

  const lang: AnswerLang = input.answerLang ?? 'chinese';
  const currentQ = (input.mode === 'free' ? input.freeQuestion : input.question) ?? '';
  // An explicit standalone question only needs recent context to sense the
  // topic (~1200 chars); anaphoric follow-ups ("那它的缺点呢？") or empty-q
  // continuous asks keep the full transcript window to resolve references.
  const ctxBudget =
    !currentQ.trim() || FOLLOW_UP_MARK.test(currentQ.trim())
      ? MAX_CONTEXT_CHARS
      : FOCUSED_TRANSCRIPT_CHARS;
  const context = clampTranscript(input.recentTranscript, ctxBudget);
  const resume = (input.resume ?? '').trim() || (input.background ?? '').trim();
  const jd = (input.jd ?? '').trim();

  // Free "随便问": raw pass-through — NO meeting-assistant persona, so identity
  // / "which model are you" questions get the model's truthful answer. The
  // transcript + KB are offered as reference: facts about the imported material
  // come from the material, everything else stays the model's own answer.
  if (input.mode === 'free') {
    // 稳定 system 头：风格档位 + 口吻约束 + 会话内不变的背景资料。
    // 逐题变化的召回/转录/技能指令一律进 user 消息——system 跨题字节稳定，
    // DeepSeek 前缀缓存才能从第二问开始命中（此前整段 refs 含 RAG 塞 system，
    // 每问都变，cache_hit 恒 0）。自由模式仍不注入面试人设（身份类问题如实答）。
    const style = buildStyleDirectives(input.richness ?? DEFAULT_RICHNESS, input.expertise ?? DEFAULT_EXPERTISE);
    const constRefs: string[] = [];
    if (resume) constRefs.push(`【本人资料（简历）】\n${resume.slice(0, MAX_BACKGROUND_CHARS)}`);
    if (jd) constRefs.push(`【岗位JD】\n${jd.slice(0, MAX_BACKGROUND_CHARS)}`);
    const notes = (input.notes ?? '').trim();
    if (notes) constRefs.push(`【个人背景】\n${notes.slice(0, MAX_NOTES_PROMPT_CHARS)}`);
    const system = [
      ...ANSWER_VOICE_DIRECTIVES,
      ...ANSWER_FAITHFULNESS_DIRECTIVES,
      ...style,
      ...(constRefs.length ? ['', '【本人背景资料】（会话内不变，供回答参考）', ...constRefs] : []),
    ].join('\n');

    const varRefs: string[] = [];
    // the prepared answer is judged against the recalled docs (see formatQaBlock),
    // so the doc block has to be built first even though it is appended after it
    const ragStyle: RagBlockStyle = { wording: input.ragTier?.wording, budgetChars: input.ragTier?.budgetChars };
    const ragBlock = formatRagContext(input.ragContext ?? [], input.ragConflicts ?? [], ragStyle);
    const advisoryRag = (input.ragTier?.wording ?? 'authoritative') === 'advisory' && !!ragBlock;
    const qa = input.qaHit;
    if (qa?.answer.trim()) {
      varRefs.push(formatQaBlock(qa.question, qa.answer, !!ragBlock, !advisoryRag));
    }
    if (ragBlock) varRefs.push(ragBlock);
    const webBlock = formatWebBlock(input.webLines ?? []);
    if (webBlock) varRefs.push(webBlock);
    const skill = (input.skillInstruction ?? '').trim();
    if (skill) varRefs.push(`【技能指令】（必须遵守）\n${skill}`);
    if (context.length) varRefs.push(formatTranscriptContext(context, input.recentSpeakers));

    const msgs: ChatMessage[] = [{ role: 'system', content: system }];
    const hist = clampHistory(input.history);
    msgs.push(...hist);
    const q = (input.freeQuestion ?? '').trim();
    const refHead = varRefs.length
      ? advisoryRag
        ? '以下是可能与问题相关的资料；先判断是否真的对得上，对得上就用它的具体内容，对不上就按通用理解作答，不要把不相关的资料讲成事实：'
        : '以下是与问题相关的资料；涉及其中的人物、项目、代码、数字时以资料为准，其余照常回答：'
      : '';
    // Multi-turn: the question goes FIRST, right before the "new question" rule.
    // Measured 2026-12-23 (live A/B against deepseek-flash): with the question
    // buried at the end of a ~1000-char reference block the model answered the
    // PREVIOUS turn's question in 2/2 runs; question-first answered the new
    // question in 2/2 runs. Single-turn keeps the original layout untouched.
    const noContextGuard =
      q && classifyQuestion(q) === 'behavioral' && !qa?.answer.trim() && !ragBlock
        ? '本次未检索到可用的项目经历资料：不要虚构具体项目、公司或数字，用一两句自然的话说明你会挑一个熟悉的项目来讲并稍作梳理即可。'
        : '';
    const paramGuard =
      !qa?.answer.trim() && !ragBlock && !webBlock ? buildUngroundedParamGuard(q, hist.length > 0) : '';
    const histRule = paramGuard && hist.length ? HISTORY_REF_FOLLOW_LINE : HISTORY_USE_LINE;
    const baseContent = hist.length
      ? `问题：${q}\n\n${noContextGuard ? noContextGuard + '\n\n' : ''}${histRule}${varRefs.length ? `\n\n${refHead}\n\n${varRefs.join('\n\n')}` : ''}`
      : varRefs.length
        ? `${refHead}\n\n${varRefs.join('\n\n')}\n\n问题：${q}${noContextGuard ? `\n\n${noContextGuard}` : ''}`
        : `${q}${noContextGuard ? `\n\n${noContextGuard}` : ''}`;
    msgs.push({ role: 'user', content: paramGuard ? `${baseContent}\n\n${paramGuard}` : baseContent });
    return msgs;
  }

  // segment / continuous: teleprompter with the stable prefix
  const msgs: ChatMessage[] = [
    {
      role: 'system',
      content: buildStablePrefix({ resume, jd, lang, notes: input.notes, layers: input.promptLayers }),
    },
  ];

  const memo = (input.memo ?? '').trim();
  if (memo) {
    // slow-changing block sits BETWEEN the stable prefix and the fast history,
    // so a memo refresh only invalidates the cache from this point on
    msgs.push({ role: 'user', content: `【面试进行备忘】（此前面试内容的滚动摘要，保持前后一致）\n${memo}` });
    msgs.push({ role: 'assistant', content: '收到，我会保持一致。' });
  }

  const hist = clampHistory(input.history);
  msgs.push(...hist);

  const contextBlock = formatTranscriptContext(context, input.recentSpeakers);
  const q = (input.question ?? '').trim();
  const hint = q ? questionHint(classifyQuestion(q), input.richness ?? DEFAULT_RICHNESS) : '';
  // fast-context knowledge: RAG recall + consistency warnings are per-question
  // and MUST NOT touch the stable prefix (prefix-cache safety, upgrade P0)
  const qa = input.qaHit;
  // KB-1: a weak block is smaller AND phrased as a possible match. `ragTier`
  // absent = the pre-KB-1 call shape, i.e. authoritative and full budget.
  const ragStyle: RagBlockStyle = { wording: input.ragTier?.wording, budgetChars: input.ragTier?.budgetChars };
  const ragBlock = formatRagContext(input.ragContext ?? [], input.ragConflicts ?? [], ragStyle);
  const advisoryRag = (input.ragTier?.wording ?? 'authoritative') === 'advisory' && !!ragBlock;
  const qaBlock = qa?.answer.trim()
    ? formatQaBlock(qa.question, qa.answer, !!ragBlock, !advisoryRag)
    : '';
  const webBlock = formatWebBlock(input.webLines ?? []);
  const consistency = (input.consistencyHint ?? '').trim();
  const knowledgeBlock = [
    qaBlock,
    ragBlock,
    webBlock,
    consistency ? `【一致性提醒】\n${consistency}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const ragAsk = advisoryRag
    ? '参考资料只是可能相关：先判断它是否真的对得上这个提问，对得上就用它的具体内容，对不上就按通用理解作答，不要把无关资料讲成项目事实。'
    : '参考资料中与问题对得上的技术结论、术语和参数要准确用上；没覆盖的技术原理可用通用知识讲清，但资料没写的实现机制不要说成我项目里做过的，他人举例不要讲成我亲历，不要编造指标。';
  const ask = q
    ? qaBlock
      ? ragBlock
        ? advisoryRag
          ? `面试官刚才说：\n“${q}”\n这道题我有准备的标准答案（见上），也检索到一些可能相关的资料。请以我的标准答案为主体组织成可以直接照着念的最终版本；资料只在确实对得上时用来补充细节，对不上就忽略。`
          : `面试官刚才说：\n“${q}”\n这道题我有准备的标准答案（见上），也检索到了相关资料。请以我的标准答案的口径和事实为主体，结合资料补充技术细节，组织成可以直接照着念的最终版本；若两者冲突且我的答案符合题意，以我的答案为准。`
        : `面试官刚才说：\n“${q}”\n这道题我有准备的答案（见上）。请直接给出我照着念的最终版本：以准备的答案为主体并把它充实完整。`
      : `面试官刚才说：\n“${q}”\n${hint ? hint + '\n' : ''}${ragBlock ? ragAsk : ''}请直接给出我可以照着念的回答。`
    : '基于上面最近的转录，面试官最新的话需要我回应。请直接给出我可以照着念的回答。';

  // Anti-fabrication guard ONLY when recall came back empty: with material in
  // hand the model must speak from it (even a workbook example is material the
  // user imported on purpose); with NOTHING in hand, an unconditional "直接给出
  // 我可以照着念的回答" made it invent a whole project (measured 2026-12-23:
  // an empty cold-start recall produced a non-existent "多租户远程接入网关").
  const behavioralGuard =
    q && classifyQuestion(q) === 'behavioral' && !qaBlock && !ragBlock
      ? '\n本次未检索到可用的项目经历资料：不要虚构具体项目、公司或数字，用一两句自然的话说明你会挑一个熟悉的项目来讲并稍作梳理即可。'
      : '';
  const paramGuard =
    !qaBlock && !ragBlock && !webBlock ? buildUngroundedParamGuard(q, hist.length > 0) : '';
  const histRule = paramGuard && hist.length ? HISTORY_REF_FOLLOW_LINE : HISTORY_USE_LINE;
  msgs.push({
    role: 'user',
    content: `${contextBlock}\n\n${knowledgeBlock ? knowledgeBlock + '\n\n' : ''}${ask}${behavioralGuard}${
      hist.length ? `\n\n${histRule}` : ''
    }${paramGuard ? `\n${paramGuard}` : ''}`,
  });
  return msgs;
}

// ---------- P2: async transcript correction ----------

/**
 * Prompt for the cheap async correction call (P2). The model sees the line in
 * question plus a little recent transcript, and is asked to return the line
 * only — no explanation, no expansion; unchanged when nothing is wrong. Kept
 * separate from the answer prompts because it is one small billed request per
 * candidate line and must not carry the answer persona/style layers.
 */
export function buildCorrectMessages(text: string, recent: string[] = []): ChatMessage[] {
  const tail = recent
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-6);
  const system = [
    '你是语音识别的纠错器。只修正其中的技术术语、专有名词、英文缩写的同音错字，以及明显的标点错误。',
    '不要扩写、不要解释、不要添加原文没有的内容。',
    '只输出纠正后的这一行文本；如果不需要修改，原样输出。',
  ].join('\n');
  const user = [...(tail.length ? [`【上文】\n${tail.join('\n')}`] : []), `【待纠错】\n${text.trim()}`].join(
    '\n\n',
  );
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
