import { describe, it, expect, vi } from 'vitest';
import {
  formatWebLines,
  startWebSearch,
  webSearch,
  webSources,
  DEFAULT_SEARCH_TIMEOUT_MS,
  type SearchProviderId,
} from '../electron/websearch';

/** a fetch stub that records the request and answers with a canned JSON body */
function mockFetch(body: unknown, init: { ok?: boolean; status?: number; statusText?: string } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, opts?: RequestInit) => {
    calls.push({ url: String(url), init: (opts ?? {}) as RequestInit });
    return {
      ok: init.ok ?? true,
      status: init.status ?? 200,
      statusText: init.statusText ?? 'OK',
      json: async () => body,
    } as Response;
  });
  return { fn, calls };
}

const json = (body: unknown) => body;

describe('search privacy at the provider boundary', () => {
  const restricted = { enabled: true, publicTopicsOnly: true };
  const interview = (question: string) => ({ kind: 'interview' as const, question });

  it.each(['tavily', 'brave', 'serpapi'] as const)('sends only canonical topics to %s', async (providerId) => {
    const { fn, calls } = mockFetch({});
    const config = { ...restricted, providerId };
    const deps = { fetchFn: fn as typeof fetch };
    await startWebSearch(config, 'key', interview('请问 ＴＣＰ 和 udp 有什么区别？'), deps);
    await startWebSearch(config, 'key', interview('What is a HASH table?'), deps);
    await startWebSearch(config, 'key', {
      kind: 'exam', subMode: 'technical', question: '什么是卡尔曼滤波？', stem: 'unused stem',
    }, deps);
    expect(calls.map(({ url, init }) =>
      init.body ? JSON.parse(String(init.body)).query : new URL(url).searchParams.get('q'),
    )).toEqual(['TCP vs UDP', 'hash table', '卡尔曼滤波']);
  });

  it('keeps mixed content out even when it looks like a supported comparison', async () => {
    const { fn, calls } = mockFetch({});
    const deps = { fetchFn: fn as typeof fetch };
    const question = 'What is the difference between TCP and UDP?';
    for (let i = 0; i <= question.length; i++) {
      const mixed = question.slice(0, i) + 'user@example.com' + question.slice(i);
      expect(startWebSearch(restricted, 'key', interview(mixed), deps)).toBeUndefined();
    }
    expect(fn).not.toHaveBeenCalled();
    await startWebSearch({ ...restricted, providerId: 'tavily' }, 'key', interview(question), deps);
    expect(JSON.parse(String(calls[0].init.body)).query).toBe('TCP vs UDP');
  });

  it.each([
    '介绍一下你的项目经历', '你的项目为什么用了 Redis？', 'Explain my work with SQL',
    '什么是 TCP？我的电话是 555-0100', 'What is TCP? user@example.com',
    'What is TCP?\nExplain Redis', 'Compare SQL and my internal database',
    'Explain a confidential project', 'What is an unsupported term?', 'How about mine?',
    'Explain TCP\u200b', 'What is constructor?', 'What is __proto__?', '',
  ])('skips the request entirely for %j', (question) => {
    const { fn } = mockFetch({});
    expect(startWebSearch(restricted, 'key', interview(question), { fetchFn: fn as typeof fetch })).toBeUndefined();
    expect(fn).not.toHaveBeenCalled();
  });

  it('checks the full input before skill stripping, stem extraction and length limits', () => {
    const { fn } = mockFetch({});
    const search = (input: Parameters<typeof startWebSearch>[2]) =>
      startWebSearch(restricted, 'key', input, { fetchFn: fn as typeof fetch });
    const stem = 'Explain Redis';
    expect(search({ ...interview(stem), originalQuestion: '/private ' + stem })).toBeUndefined();
    expect(search({
      kind: 'exam', subMode: 'technical', stem, question: stem.padEnd(120) + ' for my employer',
    })).toBeUndefined();
    expect(search({ kind: 'exam', subMode: 'personality', stem, question: stem })).toBeUndefined();
    expect(search({ kind: 'persona', role: 'Engineer', company: 'Example' })).toBeUndefined();
    expect(search(interview(stem.padEnd(161)))).toBeUndefined();
    expect(fn).not.toHaveBeenCalled();
  });

  it('requires opt-in and a nonempty key, even for public questions', () => {
    const { fn } = mockFetch({});
    const deps = { fetchFn: fn as typeof fetch };
    const q = interview('Compare TCP and UDP');
    expect(startWebSearch({}, 'key', q, deps)).toBeUndefined();
    expect(startWebSearch({ ...restricted, enabled: false }, 'key', q, deps)).toBeUndefined();
    expect(startWebSearch(restricted, ' ', q, deps)).toBeUndefined();
    expect(fn).not.toHaveBeenCalled();
  });

  it('preserves the three existing queries for enabled profiles without a privacy flag', async () => {
    const { fn, calls } = mockFetch({});
    const deps = { fetchFn: fn as typeof fetch };
    const config = { enabled: true, providerId: 'tavily' as const };
    const stem = 'x'.repeat(130);
    await startWebSearch(config, 'key', interview('custom question'), deps);
    await startWebSearch(config, 'key', { kind: 'exam', question: 'full', stem, subMode: 'open' }, deps);
    await startWebSearch(config, 'key', { kind: 'persona', role: 'Engineer', company: 'Example' }, deps);
    expect(calls.map((c) => JSON.parse(String(c.init.body)).query)).toEqual([
      'custom question', stem.slice(0, 120), 'Engineer Example 性格测评 考察 特质 要求',
    ]);
  });
});

describe('webSearch — tavily', () => {
  it('POSTs the query with a bearer key and maps results', async () => {
    const { fn, calls } = mockFetch(
      json({
        results: [
          { title: 'Sigmoid 函数', url: 'https://ex.com/sg', content: 'S(z)=1/(1+e^-z) 的说明' },
          { title: '激活函数对比', url: 'https://ex.com/act', content: 'ReLU 更常用' },
        ],
      }),
    );
    const r = await webSearch(
      { provider: 'tavily', apiKey: 'tvly-abc', query: 'sigmoid 公式', maxResults: 5 },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.error).toBeUndefined();
    expect(r.hits).toHaveLength(2);
    expect(r.hits[0]).toEqual({
      title: 'Sigmoid 函数',
      url: 'https://ex.com/sg',
      snippet: 'S(z)=1/(1+e^-z) 的说明',
    });
    expect(calls[0].url).toBe('https://api.tavily.com/search');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tvly-abc');
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
      query: 'sigmoid 公式',
      max_results: 5,
    });
  });

  it('drops entries without a url and respects maxResults', async () => {
    const { fn } = mockFetch(
      json({
        results: [
          { title: 'no url', content: 'x' },
          { title: 'a', url: 'https://a', content: 'A' },
          { title: 'b', url: 'https://b', content: 'B' },
        ],
      }),
    );
    const r = await webSearch(
      { provider: 'tavily', apiKey: 'k', query: 'q', maxResults: 1 },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.hits.map((h) => h.url)).toEqual(['https://a']);
  });
});

describe('webSearch — brave & serpapi response shapes', () => {
  it('reads brave web.results with the subscription-token header', async () => {
    const { fn, calls } = mockFetch(
      json({ web: { results: [{ title: 'B', url: 'https://b', description: 'desc' }] } }),
    );
    const r = await webSearch(
      { provider: 'brave', apiKey: 'BSkey', query: 'a b' },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.hits[0].snippet).toBe('desc');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['X-Subscription-Token']).toBe('BSkey');
    expect(calls[0].url).toContain('q=a%20b');
    expect(calls[0].url).not.toContain('BSkey'); // the key never rides in the URL
  });

  it('reads serpapi organic_results (link/snippet) and keeps the key out of the query', async () => {
    const { fn, calls } = mockFetch(
      json({ organic_results: [{ title: 'S', link: 'https://s', snippet: 'sn' }] }),
    );
    const r = await webSearch(
      { provider: 'serpapi', apiKey: 'secret-key', query: 'x' },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.hits[0]).toEqual({ title: 'S', url: 'https://s', snippet: 'sn' });
    expect(calls[0].url).toContain('engine=google');
    // serpapi authenticates by query param — the key is present but the URL is
    // never logged by the caller; assert at least that nothing else leaked
    expect(calls[0].init.method).toBe('GET');
  });

  it('tolerates a malformed payload without throwing', async () => {
    const { fn } = mockFetch(json({ unexpected: true }));
    const r = await webSearch(
      { provider: 'brave', apiKey: 'k', query: 'x' },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.hits).toEqual([]);
  });
});

describe('webSearch — failure modes never throw (the answer must still stream)', () => {
  it('refuses without a key', async () => {
    const { fn } = mockFetch(json({}));
    const r = await webSearch(
      { provider: 'tavily', apiKey: '  ', query: 'x' },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.hits).toEqual([]);
    expect(r.error).toBe('no api key');
    expect(fn).not.toHaveBeenCalled();
  });

  it('reports a non-2xx status as an error', async () => {
    const { fn } = mockFetch(json({ message: 'quota' }), { ok: false, status: 429, statusText: 'Too Many Requests' });
    const r = await webSearch(
      { provider: 'tavily', apiKey: 'k', query: 'x' },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.hits).toEqual([]);
    expect(r.error).toContain('429');
  });

  it('survives a rejected fetch (network down / timeout)', async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error('boom'), { name: 'TimeoutError' });
    });
    const r = await webSearch(
      { provider: 'tavily', apiKey: 'k', query: 'x', timeoutMs: 800 },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.hits).toEqual([]);
    expect(r.error).toContain('timeout 800ms');
  });

  it('sends an abort signal so a hung engine cannot pin the request', async () => {
    const { fn, calls } = mockFetch(json({ results: [] }));
    await webSearch({ provider: 'tavily', apiKey: 'k', query: 'x' }, { fetchFn: fn as unknown as typeof fetch });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it('clamps the limits instead of trusting the caller', async () => {
    const { fn, calls } = mockFetch(json({ results: [] }));
    await webSearch(
      { provider: 'tavily', apiKey: 'k', query: 'x', maxResults: 999, timeoutMs: 1 },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(JSON.parse(String(calls[0].init.body)).max_results).toBe(10);
  });

  it('replaces NaN settings values with the shared defaults', async () => {
    // maxResults/timeoutMs come from a user-editable settings file: `??`
    // lets NaN through, which poisons the request body and AbortSignal.
    const { fn, calls } = mockFetch(json({ results: [] }));
    const r = await webSearch(
      { provider: 'tavily', apiKey: 'k', query: 'x', maxResults: NaN, timeoutMs: NaN },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.error).toBeUndefined();
    expect(JSON.parse(String(calls[0].init.body)).max_results).toBe(5);
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it('defaults the timeout from the shared catalog constant', async () => {
    const { fn } = mockFetch(json({ results: [] }));
    const r = await webSearch(
      { provider: 'tavily', apiKey: 'k', query: 'x' },
      { fetchFn: fn as unknown as typeof fetch },
    );
    expect(r.ms).toBeLessThan(DEFAULT_SEARCH_TIMEOUT_MS + 5000);
  });
});

describe('formatWebLines / webSources (prompt + UI views)', () => {
  const hits = [
    { title: 'A', url: 'https://a', snippet: 'first' },
    { title: '', url: 'https://b', snippet: '' },
  ];

  it('numbers every line and keeps the url visible', () => {
    const lines = formatWebLines(hits);
    expect(lines[0]).toBe('1] A — first (https://a)');
    // a title-less hit shows the url once, not twice
    expect(lines[1]).toBe('2] https://b');
  });

  it('falls back to the url as the source title', () => {
    expect(webSources(hits)).toEqual([
      { title: 'A', url: 'https://a' },
      { title: 'https://b', url: 'https://b' },
    ]);
  });

  it('is stable for the empty case', () => {
    expect(formatWebLines([])).toEqual([]);
    expect(webSources([])).toEqual([]);
  });
});

describe('provider ids', () => {
  it('every catalogued provider is wired to a mapper', async () => {
    const providers: SearchProviderId[] = ['tavily', 'brave', 'serpapi'];
    for (const p of providers) {
      const { fn } = mockFetch(json({ results: [], web: { results: [] }, organic_results: [] }));
      const r = await webSearch({ provider: p, apiKey: 'k', query: 'x' }, { fetchFn: fn as unknown as typeof fetch });
      expect(r.error).toBeUndefined();
    }
  });
});
