/**
 * Collect the ASR term list from whatever this machine actually has (P1-1).
 *
 * The upgrade guide's appendix B says it plainly: on the current profile
 * `rag.kbIndex` is empty, so neither `bm25_meta.json` nor `991_index.jsonl`
 * exists and the autoKb sources (aliases, scenarios) cannot be read. That makes
 * the vector store the only automatic source here, so a collector that only
 * knows about autoKb would look implemented and do nothing.
 *
 * Deliberately pure: the caller hands in what it read, so this stays testable
 * without fs, a vector store or an embedding model.
 */
import { buildGlossary, GLOSSARY_NANO_TERMS, type Glossary } from '../../shared/glossary';

/**
 * Ordinary English words that are NOT terms. Feeding these to a decoder as
 * hotwords is the §6.6 failure mode — an irrelevant list measurably lowers
 * ordinary-word accuracy — and a prose corpus supplies plenty of them.
 *
 * Deliberately small: this filters noise, it does not try to be a lexicon.
 */
const PROSE_STOPWORDS = new Set(
  (
    'the and for with from that this these those then than there here they them their our your his her its ' +
    'are was were been being have has had not but you all any can could did does doing done how into just ' +
    'more most much must need now off once only other out over own same she should some such take than ' +
    'very what when where which while who whom why will would get gets got goes going make made may also ' +
    'about above after again against before below between both during each few further more other same too ' +
    'under until up use used using via one two three'
  ).split(/\s+/),
);

/** one bounded run of prose → the technical identifiers inside it */
export function extractAsciiTerms(text: string): string[] {
  // identifiers such as `_init_model` or `corePoolSize`; a leading underscore is
  // part of the name, and splitting it off would produce two non-terms
  const out = text.match(/_*[A-Za-z][A-Za-z0-9_]{1,}/g) ?? [];
  return out.filter((t) => {
    // a token that is only underscores/one letter is noise, not a term
    if (!/[A-Za-z][A-Za-z0-9]/.test(t.replace(/^_+/, ''))) return false;
    // an identifier keeps its underscores/case; a plain lowercase word must not
    // be an ordinary English word
    const looksLikeCode = /_/.test(t) || /[a-z][A-Z]/.test(t) || /[0-9]/.test(t);
    if (looksLikeCode) return true;
    return !PROSE_STOPWORDS.has(t.toLowerCase());
  });
}

export interface GlossaryInput {
  /** user switch; false = no list at all */
  enabled?: boolean;
  /** autoKb output, when a pre-chunked knowledge base is bound */
  kb: { aliases: Record<string, string[]>; scenarios: string[] } | null;
  /** text of the vector-store records (already fetched by the caller) */
  vectorTexts: string[];
  /** the user's own additions */
  manual: string[];
  /** how many terms the local engine accepts (defaults to the nano ceiling) */
  maxNanoTerms?: number;
}

export interface AsrGlossary {
  terms: string[];
  contextText: string;
  /** the list for a local sidecar; `parameters.hotwords` */
  hotwords: string[];
}

/** how many characters of one record to scan — a chunk's head names its terms */
const SCAN_CHARS = 1500;
/** keep the scan bounded so a huge library cannot make this the slow step */
const MAX_RECORDS = 400;

/**
 * Build both payloads from the sources present.
 *
 * Vector terms are counted by how many records mention them, which is exactly
 * the "frequency" ranking shared/glossary.ts applies — so a term that recurs
 * across the library outranks one that appears once in a footnote.
 */
export function collectGlossary(input: GlossaryInput): AsrGlossary {
  const maxNano = input.maxNanoTerms ?? GLOSSARY_NANO_TERMS;
  if (input.enabled === false) return { terms: [], contextText: '', hotwords: [] };

  const vectorTerms: string[] = [];
  for (const text of input.vectorTexts.slice(0, MAX_RECORDS)) {
    vectorTerms.push(...extractAsciiTerms(text.slice(0, SCAN_CHARS)));
  }

  const g: Glossary = buildGlossary(
    {
      kbAliases: input.kb?.aliases,
      kbScenarios: input.kb?.scenarios,
      vectorTerms,
      manual: input.manual,
    },
    { maxNanoTerms: maxNano },
  );
  return { terms: g.terms, contextText: g.contextText, hotwords: g.nanoTerms ?? [] };
}
