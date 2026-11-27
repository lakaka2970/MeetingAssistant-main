/**
 * Minimal inline-Markdown -> HTML for answer bodies.
 *
 * The answer pane is a plain-text surface: the teleprompter persona tells the
 * model not to emit Markdown, and free-ask answers arrive with `**bold**`,
 * `*italic*`, `` `code` `` and `### 标题` markers that would otherwise be shown
 * verbatim (the "raw Markdown" the user sees when a formula answer comes back).
 * This covers exactly those inline constructs, line headings and markdown
 * tables (a comparison answer legitimately needs one, and printing its pipes
 * as prose is unreadable); other block structure (nested lists, quotes) stays
 * out of scope — list bullets and `-`/`1.` markers already read fine as text.
 *
 * Everything is escaped before any markup is generated and only the fixed tags
 * <b>/<i>/<code>/<span class="md-h"> are ever produced, so the output is safe
 * for dangerouslySetInnerHTML. Pure function — unit-testable without a DOM.
 */

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => HTML_ESCAPES[c] as string);
}

/** `#{1,6} ` at line start -> a bolded heading span (the #s are consumed) */
const HEADING = /^(\s{0,3})#{1,6}[ \t]+(.+?)[ \t]*$/gm;
/** `**bold**` — no newline, no nested `*` in the body */
const BOLD = /\*\*([^\n*]+?)\*\*/g;
/**
 * `*italic*` — the lookarounds keep `2*3*4` products and leftovers of a
 * `**bold**` pass from being eaten.
 */
const ITALIC = /(^|[^*\w])\*([^*\n]+?)\*(?![*\w])/g;
/** `` `code` `` — extracted first so its content never gets emphasised */
const CODE = /`([^`\n]+)`/g;

/**
 * `| --- | :---: |` — the line that turns the row above it into a table header.
 * Requiring at least two cells keeps a lone `|---|` divider out.
 */
const TABLE_SEPARATOR = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/;

/** `| a | b |` -> ['a', 'b']; leading/trailing pipes are optional */
function rowCells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function inlineCell(cell: string): string {
  return cell.replace(BOLD, '<b>$1</b>').replace(ITALIC, '$1<i>$2</i>');
}

/**
 * Markdown table -> real table markup. The answer pane used to print the raw
 * pipes (unreadable next to wrapped prose), and a table is exactly what a
 * comparison answer needs. Header cells keep their `<th>` role; body rows pad
 * to the header width so a ragged row cannot shift the columns.
 */
function renderTable(header: string[], rows: string[][]): string {
  const th = header.map((c) => `<th>${inlineCell(c)}</th>`).join('');
  const body = rows
    .map(
      (r) =>
        `<tr>${header.map((_, i) => `<td>${inlineCell(r[i] ?? '')}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Replace every markdown table block; everything else passes through. */
function renderTables(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const sep = lines[i + 1];
    if (lines[i].includes('|') && sep && TABLE_SEPARATOR.test(sep.trim())) {
      const header = rowCells(lines[i]);
      const rows: string[][] = [];
      let j = i + 2;
      for (; j < lines.length; j++) {
        if (!lines[j].includes('|') || !lines[j].trim()) break;
        rows.push(rowCells(lines[j]));
      }
      out.push(renderTable(header, rows));
      i = j - 1;
      continue;
    }
    out.push(lines[i]);
  }
  return out.join('\n');
}

export function renderMarkdownLite(text: string): string {
  if (!text) return '';
  let out = escapeHtml(text);

  // 1. code spans -> sentinel placeholders (their bodies stay escaped and are
  //    never touched by the emphasis passes below)
  const spans: string[] = [];
  out = out.replace(CODE, (_m, body: string) => {
    spans.push(`<code class="md-c">${body}</code>`);
    return `\u0000${spans.length - 1}\u0000`;
  });

  // 2. tables (before the line passes: their cells get their own emphasis)
  out = renderTables(out);

  // 3. line headings, then inline emphasis
  out = out.replace(HEADING, (_m, indent: string, body: string) => `${indent}<span class="md-h">${body}</span>`);
  out = out.replace(BOLD, '<b>$1</b>');
  out = out.replace(ITALIC, '$1<i>$2</i>');

  // 4. restore code spans
  out = out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)] ?? '');
  return out;
}
