/**
 * P1-1 term catalogs for the ASR engines.
 *
 * Two hard external limits drive the whole design, and both are about the
 * SERVICE refusing the request rather than degrading it:
 *   fun-asr-realtime  input.context  ≤ 5 input_text messages, ≤ 400 chars per turn
 *   Fun-ASR-Nano      generate(hotwords=[...])  — 5–15 terms; too many hurts
 *                                                ordinary-word accuracy
 * So the interesting behaviour is not "collect terms", it is "cut to fit
 * without inventing, splitting a term in half, or wasting the budget".
 */
import { describe, expect, it } from 'vitest';
import {
  GLOSSARY_CONTEXT_CHARS,
  GLOSSARY_MAX_MESSAGES,
  GLOSSARY_NANO_TERMS,
  buildGlossary,
  contextMessages,
  inputContextFor,
  isLocalEndpoint,
} from '../shared/glossary';

const nb = (n: number): string => '水'.repeat(n);

describe('buildGlossary — where terms come from', () => {
  it('ranks the sources in the documented order: kb > vectors > manual', () => {
    const g = buildGlossary({
      manual: ['手工词'],
      vectorTerms: ['向量词'],
      kbAliases: { 中文术语: ['EnglishTerm'] },
      kbScenarios: ['场景词'],
    });
    expect(g.terms.indexOf('场景词')).toBeLessThan(g.terms.indexOf('向量词'));
    expect(g.terms.indexOf('向量词')).toBeLessThan(g.terms.indexOf('手工词'));
    expect(g.terms).toContain('中文术语');
    expect(g.terms).toContain('EnglishTerm');
  });

  it('drops single characters, blanks and duplicates, keeping the first casing', () => {
    const g = buildGlossary({
      vectorTerms: ['Redis', 'r', '', '  ', 'redis', 'Redis', 'IoU'],
    });
    expect(g.terms).toEqual(['Redis', 'IoU']);
  });

  it('survives empty / missing sources', () => {
    expect(buildGlossary({})).toEqual({ terms: [], contextText: '' });
    const g = buildGlossary({ vectorTerms: [], manual: [], kbAliases: {} });
    expect(g.terms).toEqual([]);
    expect(g.contextText).toBe('');
  });

  it('orders same-source terms by frequency (most mentioned first)', () => {
    const g = buildGlossary({
      vectorTerms: ['罕见词', '常见词', '常见词', '常见词', '中等词', '中等词'],
    });
    expect(g.terms).toEqual(['常见词', '中等词', '罕见词']);
  });
});

describe('buildGlossary — the fun-asr input.context limits', () => {
  it('never exceeds five messages or 400 chars each', () => {
    const many = Array.from({ length: 80 }, (_, i) => `术语${String(i).padStart(2, '0')}`);
    const g = buildGlossary({ vectorTerms: many });
    const msgs = contextMessages(g.terms);
    expect(msgs.length).toBeLessThanOrEqual(GLOSSARY_MAX_MESSAGES);
    for (const m of msgs) expect(m.length).toBeLessThanOrEqual(GLOSSARY_CONTEXT_CHARS);
    // and the joined text is exactly what goes on the wire
    expect(g.contextText).toBe(msgs.join('\n'));
  });

  it('never cuts a term in half at a message boundary', () => {
    const terms = Array.from({ length: 30 }, (_, i) => `长术语名称第${i}号`);
    for (const m of contextMessages(terms)) {
      for (const piece of m.split(/[、,，\s]+/).filter(Boolean)) {
        // every piece is a whole term (or a term plus its separator remainder)
        expect(terms.some((t) => piece.startsWith(t) || t.startsWith(piece))).toBe(true);
      }
    }
  });

  it('drops a term longer than one whole message instead of truncating it', () => {
    const huge = nb(GLOSSARY_CONTEXT_CHARS + 50);
    const g = buildGlossary({ vectorTerms: [huge, 'Redis'] });
    // truncating would hand the engine a non-word; it must be dropped
    expect(g.terms).not.toContain(huge);
    expect(contextMessages([huge, 'Redis']).join('')).not.toContain(huge);
    expect(contextMessages([huge, 'Redis']).join('')).toContain('Redis');
  });
});

describe('buildGlossary — the nano hotword limit', () => {
  it('keeps at most GLOSSARY_NANO_TERMS, best first', () => {
    const many = Array.from({ length: 40 }, (_, i) => `词条${String(i).padStart(2, '0')}`);
    const g = buildGlossary({ vectorTerms: many }, { maxNanoTerms: GLOSSARY_NANO_TERMS });
    expect(GLOSSARY_NANO_TERMS).toBe(15);
    expect(g.nanoTerms!.length).toBeLessThanOrEqual(15);
    expect(g.nanoTerms).toEqual(g.terms.slice(0, 15));
  });

  it('omits nanoTerms when no cap was asked for', () => {
    expect(buildGlossary({ vectorTerms: ['Redis'] }).nanoTerms).toBeUndefined();
  });
});

describe('inputContextFor — the model gate', () => {
  it('sends context to fun-asr only', () => {
    const c = inputContextFor('fun-asr-realtime', 'Redis、NMS');
    expect(c).toEqual([{ role: 'user', type: 'input_text', text: 'Redis、NMS' }]);
  });

  it('refuses paraformer, which would fail the whole task', () => {
    expect(inputContextFor('paraformer-realtime-v2', 'Redis')).toBeUndefined();
  });

  it('is undefined for an empty list (nothing to say, nothing to send)', () => {
    expect(inputContextFor('fun-asr-realtime', '   ')).toBeUndefined();
  });
});

describe('isLocalEndpoint', () => {
  it('recognises the sidecar and nothing else', () => {
    expect(isLocalEndpoint('ws://127.0.0.1:10097')).toBe(true);
    expect(isLocalEndpoint('ws://localhost:10097')).toBe(true);
    expect(isLocalEndpoint('wss://ws.cn-beijing.aliyuncs.com/api-ws/v1/inference')).toBe(false);
    expect(isLocalEndpoint('not a url')).toBe(false);
  });
});

describe('inputContextFor — the ≥2-message case', () => {
  it('splits a packed list back into service-sized messages', () => {
    // 3 messages' worth of terms, each already ≤400 chars
    const terms = Array.from({ length: 60 }, (_, i) => `术语名称第${String(i).padStart(2, '0')}号`);
    const g = buildGlossary({ vectorTerms: terms });
    const msgs = inputContextFor('fun-asr-realtime', g.contextText)!;
    expect(msgs.length).toBeGreaterThan(1);
    expect(msgs.length).toBeLessThanOrEqual(GLOSSARY_MAX_MESSAGES);
    for (const m of msgs) expect(m.text.length).toBeLessThanOrEqual(GLOSSARY_CONTEXT_CHARS);
  });
});
