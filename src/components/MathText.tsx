import { memo, useMemo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { splitCodeFences } from '../../shared/codeFences';
import { splitMath } from '../../shared/mathSplit';
import { escapeHtml, renderMarkdownLite } from '../../shared/markdownLite';
import { CodeBlock, type CodeBlockLabels } from './CodeBlock';

/**
 * Renders an answer body: fenced code goes to {@link CodeBlock} (monospace,
 * scrolling, highlight), everything else to {@link ProseText} with inline math
 * typeset by KaTeX and the common inline Markdown constructs (bold / italic /
 * code / line headings) turned into markup. The LLM answers arrive as plain
 * text, so a ``` fence would otherwise show its own backticks in a proportional
 * font and LaTeX delimiters would show verbatim. {@link splitCodeFences} peels
 * the fences off first — which also keeps a shell `$((a+b))` out of the math
 * splitter — and then {@link splitMath} + {@link renderMarkdownLite} handle the
 * prose exactly the way they did before; prose is escaped before any markup is
 * generated.
 */

/** Bounded cache: KaTeX renderToString is ~0.5–2 ms per formula; memoizing it
 *  means unchanged formulas are not re-typeset on every streaming token. */
const MATH_HTML_CACHE_MAX = 256;
const mathHtmlCache = new Map<string, string>();

function renderMath(tex: string, display: boolean): string {
  const key = `${display ? 'D' : 'I'}${tex}`;
  const cached = mathHtmlCache.get(key);
  if (cached !== undefined) return cached;
  let html: string;
  try {
    html = katex.renderToString(tex, {
      throwOnError: false,
      displayMode: display,
      strict: false,
    });
  } catch {
    // belt-and-suspenders: renderToString should not throw with throwOnError
    // false, but never let one bad formula take down the whole answer pane.
    // Escape first — the tex comes from model output.
    const raw = `${display ? '$$' : '$'}${tex}${display ? '$$' : '$'}`;
    html = `<span>${escapeHtml(raw)}</span>`;
  }
  if (mathHtmlCache.size >= MATH_HTML_CACHE_MAX) mathHtmlCache.clear();
  mathHtmlCache.set(key, html);
  return html;
}

/** The pre-fence-split renderer, moved here verbatim: an answer without a
 *  fence must reach the DOM exactly as it did before this component existed. */
const ProseText = memo(function ProseText({ text }: { text: string }) {
  const segs = useMemo(() => splitMath(text), [text]);
  return (
    <>
      {segs.map((s, i) =>
        s.type === 'text' ? (
          // escaped by renderMarkdownLite — only <b>/<i>/<code>/<span> survive
          <span key={i} dangerouslySetInnerHTML={{ __html: renderMarkdownLite(s.text) }} />
        ) : (
          // KaTeX output is generated from escaped source — safe to inject.
          <span key={i} dangerouslySetInnerHTML={{ __html: renderMath(s.tex, s.display) }} />
        ),
      )}
    </>
  );
});

/**
 * Answer text arrives from a model (CRLF or a lone CR turns a table into
 * overlapping lines under `white-space: pre-wrap`) and may carry markdown
 * image syntax, which this text-only pane cannot show.
 */
function normalizeAnswerText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '');
}

export const MathText = memo(function MathText({ text, codeLabels }: { text: string; codeLabels?: CodeBlockLabels }) {
  // a trailing bare fence mid-stream yields body: '' — drop it rather than
  // paint an empty framed block with three buttons around nothing
  const segs = useMemo(
    () => splitCodeFences(normalizeAnswerText(text)).filter((s) => s.kind !== 'code' || s.body !== ''),
    [text],
  );
  return (
    <>
      {segs.map((seg, i) =>
        seg.kind === 'code' ? (
          <CodeBlock key={i} lang={seg.lang} code={seg.body} labels={codeLabels} />
        ) : (
          <ProseText key={i} text={seg.text} />
        ),
      )}
    </>
  );
});
