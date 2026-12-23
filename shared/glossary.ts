/**
 * Technical-term catalogs for the ASR layer (P1-1).
 *
 * The problem: a streaming engine transcribes 「Redis」 as 「瑞迪斯」 and 「NMS」 as
 * 「嗯嗯艾斯」, and no later stage can fix it cheaply — a correction pass risks
 * turning a correct word into a wrong one. The engine itself accepts a domain
 * term list at ZERO extra latency, so this is the one accuracy knob that costs
 * nothing.
 *
 * The constraints are the service's, not ours, and they are hard failures:
 *   Aliyun fun-asr-realtime  input.context: ≤5 input_text messages, ≤400 chars
 *                                          per turn, ≤400 chars total per turn
 *   Aliyun paraformer        no input.context at all (only vocabulary_id)
 *   local Fun-ASR-Nano       generate(hotwords=[…]): 5–15 terms; more than that
 *                            measurably degrades ordinary-word accuracy
 *   local paraformer-zh      no hotwords (that is SeACo-Paraformer's feature)
 *
 * So the whole job is: rank the terms that matter, then cut to fit WITHOUT
 * splitting a term or truncating one (a half term is a non-word the engine will
 * happily prefer).
 *
 * Pure: no fs, no electron, no network. The sources are collected by main.
 */

/** `input.context`: how many `input_text` messages one run-task may carry */
export const GLOSSARY_MAX_MESSAGES = 5;
/** `input.context`: the character budget of ONE message (and of the whole turn) */
export const GLOSSARY_CONTEXT_CHARS = 400;
/** Fun-ASR-Nano `hotwords`: the documented sweet spot's upper bound */
export const GLOSSARY_NANO_TERMS = 15;
/** one term longer than this is not a term — it is a chunk of prose */
export const GLOSSARY_MAX_TERM_CHARS = 40;

export interface GlossarySources {
  /** autoKb `bm25_meta.json` aliases: term → its other spellings */
  kbAliases?: Record<string, string[]>;
  /** autoKb chunk `scenarios` (asciiTerms of the section + LLM keywords) */
  kbScenarios?: string[];
  /** extracted from the vector store (this machine usually has only this) */
  vectorTerms?: string[];
  /** the user's own list: project code names, people, internal shorthand */
  manual?: string[];
}

export interface GlossaryOptions {
  /** also produce a `hotwords` list for the local nano engine */
  maxNanoTerms?: number;
  maxTermChars?: number;
}

export interface Glossary {
  /** ranked, deduped, cut-proof — the canonical term list */
  terms: string[];
  /** ready-to-send `input.context` text ('' when there is nothing to send) */
  contextText: string;
  /** present only when `maxNanoTerms` was asked for */
  nanoTerms?: string[];
}

/** a term candidate plus where it came from and how often it was seen */
interface Candidate {
  term: string;
  /** lower wins: 0 = knowledge-base alias/scenario, 1 = vectors, 2 = manual */
  sourceRank: number;
  count: number;
}

const SOURCE_KB = 0;
const SOURCE_VECTOR = 1;
const SOURCE_MANUAL = 2;

function add(out: Map<string, Candidate>, term: string, sourceRank: number, maxChars: number): void {
  const t = term.trim();
  if (t.length < 2 || t.length > maxChars) return;
  // case-insensitive identity so `Redis` and `redis` are one term, but the
  // FIRST spelling wins — an engine's vocabulary is case-sensitive text
  const key = t.toLowerCase();
  const prev = out.get(key);
  if (prev) {
    prev.count += 1;
    // a better source upgrades the rank but not the spelling
    if (sourceRank < prev.sourceRank) prev.sourceRank = sourceRank;
    return;
  }
  out.set(key, { term: t, sourceRank, count: 1 });
}

/**
 * Collect, dedupe and rank the term list.
 *
 * Ranking: knowledge-base terms first (they were derived from the material the
 * user actually discusses), then vector-store terms, then the manual list — and
 * within one source, by how often it appeared. Manual comes last on purpose: it
 * is the safety net for names the corpus cannot contain, not the main source.
 */
export function buildGlossary(s: GlossarySources, o: GlossaryOptions = {}): Glossary {
  const maxChars = o.maxTermChars ?? GLOSSARY_MAX_TERM_CHARS;
  const acc = new Map<string, Candidate>();

  for (const [term, aliases] of Object.entries(s.kbAliases ?? {})) {
    add(acc, term, SOURCE_KB, maxChars);
    for (const a of aliases) add(acc, a, SOURCE_KB, maxChars);
  }
  for (const t of s.kbScenarios ?? []) add(acc, t, SOURCE_KB, maxChars);
  for (const t of s.vectorTerms ?? []) add(acc, t, SOURCE_VECTOR, maxChars);
  for (const t of s.manual ?? []) add(acc, t, SOURCE_MANUAL, maxChars);

  const ranked = [...acc.values()].sort(
    (a, b) => a.sourceRank - b.sourceRank || b.count - a.count || a.term.localeCompare(b.term),
  );
  const terms = ranked.map((c) => c.term);
  const out: Glossary = { terms, contextText: contextMessages(terms).join('\n') };
  if (o.maxNanoTerms !== undefined) {
    // The local engine ONLY sees `hotwords`, and the UI advertises 手写补充 — so
    // a manual term must survive the cut even when the vector store fills every
    // slot with auto-extracted tokens (it will: a real library yields hundreds).
    const cap = Math.max(0, o.maxNanoTerms);
    const manualTerms = [...acc.values()]
      .filter((c) => c.sourceRank === SOURCE_MANUAL)
      .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
      .map((c) => c.term);
    const reserved = manualTerms.slice(0, Math.min(cap, Math.ceil(cap / 3)));
    const rest = terms.filter((t) => !reserved.includes(t));
    out.nanoTerms = [...reserved, ...rest].slice(0, cap);
  }
  return out;
}

/**
 * Pack the terms into at most {@link GLOSSARY_MAX_MESSAGES} messages of at most
 * {@link GLOSSARY_CONTEXT_CHARS} characters.
 *
 * The per-TURN total is also 400 chars (user+assistant text combined), which is
 * why the default budget is ONE message's worth: staying inside the documented
 * total beats filling the message count and hoping the per-turn rule is not
 * enforced. `maxMessages`/`maxChars` stay parameterised so a corrected service
 * limit is a one-line change.
 *
 * A term that does not fit the remaining budget of the current message starts
 * the NEXT message rather than being truncated or skipped — dropping it would
 * lose a term that might fit after rebalancing, and truncating it would hand
 * the engine a non-word. A term longer than a whole message is skipped (it is
 * prose, not a term).
 */
export function contextMessages(
  terms: string[],
  maxMessages = GLOSSARY_MAX_MESSAGES,
  maxChars = GLOSSARY_CONTEXT_CHARS,
): string[] {
  const out: string[] = [];
  let cur = '';
  for (const raw of terms) {
    const t = raw.trim();
    if (!t) continue;
    if (t.length > maxChars) continue;
    if (!cur) {
      cur = t;
      continue;
    }
    // '、' is one char in a UTF-16 string, and the engine sees the joined text
    if (cur.length + 1 + t.length <= maxChars) {
      cur += `、${t}`;
      continue;
    }
    out.push(cur);
    if (out.length >= maxMessages) return out;
    cur = t;
  }
  if (cur) out.push(cur);
  return out.slice(0, maxMessages);
}

/**
 * `input.context` payload for one fun-asr run-task, or undefined when the model
 * or the term list cannot carry it.
 *
 * Model gate is deliberate: only `fun-asr` accepts `input.context`. Sending it
 * to paraformer is not a no-op — the service can fail the whole task, which
 * costs a sentence (and a live interview) to learn something the model name
 * already said.
 */
export function inputContextFor(
  model: string,
  contextText: string,
): { role: 'user'; type: 'input_text'; text: string }[] | undefined {
  const text = contextText.trim();
  if (!text) return undefined;
  if (!/fun-asr/i.test(model)) return undefined;
  // contextText is already newline-joined, packed messages (see buildGlossary);
  // re-splitting keeps one term list from collapsing into a single 2000-char
  // message, which the service would reject for exceeding its per-message cap
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const messages = (lines.length ? lines : [text]).slice(0, GLOSSARY_MAX_MESSAGES);
  return messages.map((m) => ({ role: 'user' as const, type: 'input_text' as const, text: m.slice(0, GLOSSARY_CONTEXT_CHARS) }));
}

/**
 * True when `baseUrl` points at a local sidecar. Some parameters are only safe
 * there: the cloud endpoint answers an unknown parameter with `task-failed`,
 * which would take out every sentence rather than one word.
 */
export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== 'ws:' && u.protocol !== 'http:') return false;
    const h = u.hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}
