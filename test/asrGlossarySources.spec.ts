/**
 * Where the ASR term list comes from on a real machine.
 *
 * The guide is explicit that on this profile `rag.kbIndex` is empty, so the
 * autoKb artifacts (aliases, scenarios) do not exist and only vector-store
 * records do. A collector that quietly returns [] there would make P1-1 look
 * implemented while doing nothing.
 */
import { describe, expect, it } from 'vitest';
import { collectGlossary, extractAsciiTerms } from '../electron/asr/glossarySources';

describe('extractAsciiTerms', () => {
  it('pulls technical ASCII identifiers out of prose', () => {
    const terms = extractAsciiTerms('线程池 corePoolSize 与 maximumPoolSize，缓存用 Redis 和 LRU。');
    expect(terms).toEqual(expect.arrayContaining(['corePoolSize', 'maximumPoolSize', 'Redis', 'LRU']));
  });

  it('drops single letters, pure numbers and markdown noise', () => {
    const terms = extractAsciiTerms('a b 123 __init__ HTTP2 __proto__ x1');
    expect(terms).not.toContain('a');
    expect(terms).not.toContain('123');
    expect(terms).toContain('HTTP2');
  });

  it('keeps a snake_case identifier whole rather than splitting it', () => {
    // `_init_` split from `model` is two non-terms the engine would bias toward
    const terms = extractAsciiTerms('调用 _init_model 即可');
    expect(terms.some((t) => t.includes('init_model'))).toBe(true);
  });
});

describe('collectGlossary', () => {
  it('uses the knowledge base when it is bound', () => {
    const g = collectGlossary({
      kb: { aliases: { 非极大值抑制: ['NMS'] }, scenarios: ['目标检测'] },
      vectorTexts: [],
      manual: [],
    });
    expect(g.terms).toEqual(expect.arrayContaining(['非极大值抑制', 'NMS', '目标检测']));
    expect(g.contextText).not.toBe('');
    expect(g.hotwords!.length).toBeLessThanOrEqual(15);
  });

  it('falls back to vector-store text when kb is empty (this machine)', () => {
    const g = collectGlossary({
      kb: null,
      vectorTexts: ['用 Redis 做缓存，注意 LRU 淘汰'],
      manual: [],
    });
    expect(g.terms).toEqual(expect.arrayContaining(['Redis', 'LRU']));
  });

  it('returns nothing rather than noise when every source is empty', () => {
    const g = collectGlossary({ kb: null, vectorTexts: [], manual: [] });
    expect(g.terms).toEqual([]);
    expect(g.contextText).toBe('');
    expect(g.hotwords).toEqual([]);
  });

  it('lets a manual term outrank an incidental mention in a long document', () => {
    // the user typed the project code name; a stray mention must not push it out
    const g = collectGlossary({
      kb: null,
      vectorTexts: ['Redis Redis Redis 提到一次代号 宜播 的系统'],
      manual: ['宜播'],
    });
    expect(g.terms).toContain('宜播');
  });

  it('respects the switch: off means no list at all', () => {
    const g = collectGlossary({
      enabled: false,
      kb: { aliases: { Redis: ['REIDIS'] }, scenarios: [] },
      vectorTexts: ['Redis'],
      manual: ['Redis'],
    });
    expect(g).toEqual({ terms: [], contextText: '', hotwords: [] });
  });
});

describe('collectGlossary — what the LOCAL engine actually receives', () => {
  it('reserves hotword slots for the user\'s own terms', () => {
    // The UI advertises 手写补充, and the local engine only ever sees
    // `hotwords`. Ranking manual last made them unreachable: with any real
    // record set the 15 slots fill with auto-extracted tokens.
    const records = Array.from({ length: 40 }, (_, i) => `config api deploy service_${i} module_${i}`);
    const g = collectGlossary({ kb: null, vectorTexts: records, manual: ['宜播', '零拷贝'] });
    expect(g.hotwords).toContain('宜播');
    expect(g.hotwords).toContain('零拷贝');
  });

  it('drops ordinary English words instead of feeding them as decoder bias', () => {
    // §6.6 risk: an irrelevant list degrades ordinary-word accuracy
    const g = collectGlossary({
      kb: null,
      vectorTexts: ['The API is from the team and it goes to the module. We also use Redis.'],
      manual: [],
    });
    expect(g.terms).not.toContain('The');
    expect(g.terms).not.toContain('and');
    expect(g.terms).not.toContain('from');
    expect(g.terms).toContain('Redis');
  });
});
