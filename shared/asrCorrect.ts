/**
 * P1-2: local, zero-network correction of technical terms in the ASR text.
 *
 * Runs synchronously in the ASR worker before partial/segment are posted — no
 * network, no model, no added first-token latency. The insight is that most
 * Chinese ASR errors on technical terms are homophones or near-homophones of a
 * term the user has already told us about (P1-1's glossary), so a pinyin
 * comparison against that same list is enough to fix them.
 *
 * The rule is deliberately conservative: a correction that turns a right word
 * into a wrong one is worse than the typo it fixes. We therefore:
 *  - compare only 2–6 CJK-char windows (and never touch ASCII, so a correct
 *    English term can never be rewritten);
 *  - rewrite only on an exact toneless-pinyin match, or (for terms of 3+ chars)
 *    a pinyin edit distance of at most 1;
 *  - skip candidates that are themselves glossary terms, ambiguous homophones
 *    (two terms share one pinyin), numbers, code spans, and URLs.
 *
 * Pure: no fs, no electron, no network.
 */
import { pinyin } from 'pinyin-pro';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const DIGIT = /[0-9０-９]/;

export interface Correction {
  from: string;
  to: string;
}

export interface CorrectResult {
  text: string;
  changes: Correction[];
}

export interface CorrectOptions {
  /** shortest candidate window in CJK chars (default 2) */
  minWindow?: number;
  /** longest candidate window in CJK chars (default 6) */
  maxWindow?: number;
}

/** pinyin-pro returns one entry per code point; non-CJK pass through as-is */
function tonelessSyllables(s: string): string[] {
  try {
    const out = pinyin(s, { toneType: 'none', type: 'array' });
    return Array.isArray(out) ? out : [];
  } catch {
    return [];
  }
}

/** true when a and b differ by at most one insert/delete/substitute */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    let diff = 0;
    for (let k = 0; k < a.length; k++) {
      if (a[k] !== b[k] && ++diff > 1) return false;
    }
    return true;
  }
  const short = a.length < b.length ? a : b;
  const long = a.length < b.length ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else if (skipped) {
      return false;
    } else {
      skipped = true;
      j++;
    }
  }
  return true;
}

/**
 * Character-level mask of spans the correction must not touch: inline/fenced
 * code (backtick runs) and URLs. Indexed by code point, matching `chars`.
 */
function buildMask(chars: string[]): boolean[] {
  const n = chars.length;
  const masked = new Array<boolean>(n).fill(false);
  const mark = (from: number, to: number): void => {
    for (let k = from; k < to && k < n; k++) masked[k] = true;
  };
  for (let i = 0; i < n; ) {
    if (chars[i] === '`') {
      let ticks = 0;
      while (i + ticks < n && chars[i + ticks] === '`') ticks++;
      let j = i + ticks;
      let closed = false;
      while (j < n) {
        if (chars[j] === '`') {
          let k = 0;
          while (j + k < n && chars[j + k] === '`') k++;
          if (k >= ticks) {
            mark(i, j + k);
            i = j + k;
            closed = true;
            break;
          }
          j += k;
        } else {
          j++;
        }
      }
      if (!closed) i += ticks;
      continue;
    }
    if (/^https?:\/\//i.test(chars.slice(i, i + 8).join(''))) {
      let j = i;
      while (j < n && !/\s/.test(chars[j])) j++;
      mark(i, j);
      i = j;
      continue;
    }
    i++;
  }
  return masked;
}

interface Entry {
  term: string;
  py: string;
  len: number;
}

/**
 * Correct technical terms in one transcript text against the glossary.
 *
 * Returns the rewritten text and the list of changes actually made. The caller
 * decides whether to apply it (`on`), only log it (`dry-run`), or skip the call
 * entirely (`off`).
 */
export function correctTranscript(
  text: string,
  glossary: string[],
  opts: CorrectOptions = {},
): CorrectResult {
  const minWindow = Math.max(2, Math.floor(opts.minWindow ?? 2));
  const maxWindow = Math.max(minWindow, Math.floor(opts.maxWindow ?? 6));
  if (!text || !glossary?.length) return { text, changes: [] };

  const termSet = new Set<string>();
  for (const raw of glossary) {
    const t = raw.trim();
    if (t) termSet.add(t);
  }

  // Only pure-CJK terms of a window-able length can be compared by pinyin.
  // A Latin term is left to the engine's own vocabulary (P1-1) — pinyin says
  // nothing about how "Redis" is spelled, and guessing would be a mis-change.
  const entries: Entry[] = [];
  const exact = new Map<string, string[]>();
  const byLen = new Map<number, Entry[]>();
  for (const term of termSet) {
    const tChars = Array.from(term);
    if (tChars.length < minWindow || tChars.length > maxWindow) continue;
    if (!tChars.every((c) => CJK.test(c))) continue;
    const syl = tonelessSyllables(term);
    if (syl.length !== tChars.length) continue;
    const py = syl.join('');
    if (!py) continue;
    const e: Entry = { term, py, len: tChars.length };
    entries.push(e);
    const key = `${e.len}:${py}`;
    const list = exact.get(key);
    if (list) list.push(term);
    else exact.set(key, [term]);
    const bucket = byLen.get(e.len);
    if (bucket) bucket.push(e);
    else byLen.set(e.len, [e]);
  }
  if (!entries.length) return { text, changes: [] };

  const chars = Array.from(text);
  const masked = buildMask(chars);
  const changes: Correction[] = [];
  let out = '';

  const matchAt = (len: number, py: string, candidate: string): string | undefined => {
    const exactList = exact.get(`${len}:${py}`);
    if (exactList) {
      if (exactList.length === 1) return exactList[0] === candidate ? undefined : exactList[0];
      return undefined; // two glossary terms share this pinyin — never guess
    }
    if (len < 3) return undefined; // edit distance is for 3+ char terms only
    let found: string | undefined;
    for (const e of byLen.get(len) ?? []) {
      if (e.term === candidate) continue;
      if (Math.abs(e.py.length - py.length) > 1) continue;
      if (withinOneEdit(py, e.py)) {
        if (found) return undefined; // ambiguous
        found = e.term;
      }
    }
    return found;
  };

  let i = 0;
  while (i < chars.length) {
    if (!CJK.test(chars[i]) || masked[i]) {
      out += chars[i++];
      continue;
    }
    // one contiguous CJK run (masks split runs)
    let runEnd = i;
    while (runEnd < chars.length && CJK.test(chars[runEnd]) && !masked[runEnd]) runEnd++;
    const runChars = chars.slice(i, runEnd);
    const syl = tonelessSyllables(runChars.join(''));
    if (syl.length !== runChars.length) {
      out += runChars.join('');
      i = runEnd;
      continue;
    }
    let pos = 0;
    while (pos < runChars.length) {
      let matched = false;
      const maxL = Math.min(maxWindow, runChars.length - pos);
      for (let L = maxL; L >= minWindow; L--) {
        const candidate = runChars.slice(pos, pos + L).join('');
        if (termSet.has(candidate)) continue; // already a glossary term
        const left = i + pos > 0 ? chars[i + pos - 1] : '';
        const right = i + pos + L < chars.length ? chars[i + pos + L] : '';
        if (DIGIT.test(left) || DIGIT.test(right)) continue; // numeric context: do not touch
        const py = syl.slice(pos, pos + L).join('');
        const target = matchAt(L, py, candidate);
        if (target) {
          out += target;
          changes.push({ from: candidate, to: target });
          pos += L;
          matched = true;
          break;
        }
      }
      if (!matched) out += runChars[pos++];
    }
    i = runEnd;
  }

  return { text: out, changes };
}

/**
 * P2: is this line worth an async LLM correction call?
 *
 * Every such call is a billed request, so only lines with a term signal go out:
 * a Latin technical token, a glossary term appearing verbatim, or a P1-2
 * pinyin candidate (same phrase-matching rule as `correctTranscript`). Ordinary
 * chit-chat gets no call.
 */
export function looksTechnical(text: string, glossary: string[] = []): boolean {
  if (!text) return false;
  if (/[A-Za-z][A-Za-z0-9_]{1,}/.test(text)) return true;
  if (!glossary?.length) return false;
  const low = text.toLowerCase();
  for (const raw of glossary) {
    const term = raw.trim();
    if (term.length < 2) continue;
    if (low.includes(term.toLowerCase())) return true;
  }
  return correctTranscript(text, glossary).changes.length > 0;
}
