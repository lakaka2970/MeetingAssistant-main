/**
 * Model thinking-effort mapping (shared): one UI ladder (off/low/medium/high)
 * translated per provider style into the request fields each vendor actually
 * accepts. Pure data + pure function — importable from renderer and main.
 */

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';

/**
 * How a provider spells its thinking control:
 *  - 'deepseek':        thinking {type} + reasoning_effort (low|high|max)
 *  - 'thinking_type':   thinking {type} only (GLM-style binary switch)
 *  - 'enable_thinking': enable_thinking bool + thinking_budget int (DashScope)
 *  - 'reasoning_effort': reasoning_effort string (OpenAI-compatible ladder)
 */
export type ThinkingStyle = 'deepseek' | 'thinking_type' | 'enable_thinking' | 'reasoning_effort';

export interface ThinkingCapability {
  style: ThinkingStyle;
  /** non-off levels this model actually exposes in the UI */
  levels: Exclude<ThinkingLevel, 'off'>[];
}

/**
 * Resolve what (if anything) an endpoint should send for its thinking level.
 *
 * Guard rail (root cause found 2026-12-23): DeepSeek enables thinking at HIGH
 * effort by default when the request omits `thinking`. A model preset that
 * forgot to declare `thinking` capability (deepseek-flash was missing it)
 * therefore silently thought even when the user chose 思考 = off — burning
 * 4–7 s of time-to-first-token and eating the max_tokens budget with
 * reasoning tokens (an 800-token cap left only 8 characters of answer).
 * For level 'off' on a DeepSeek endpoint, send the switch even without a
 * declared capability. Other levels still require a declared capability so
 * unknown vendors never receive unfamiliar request fields.
 */
export function resolveThinkingOption(input: {
  baseUrl?: string;
  model?: string;
  thinking?: ThinkingCapability;
  level?: ThinkingLevel;
}): { style: ThinkingStyle; level: ThinkingLevel } | undefined {
  if (input.thinking && input.level) return { style: input.thinking.style, level: input.level };
  if (input.level === 'off' && looksDeepSeekEndpoint(input.baseUrl, input.model)) {
    return { style: 'deepseek', level: 'off' };
  }
  return undefined;
}

export function offThinkingOption(
  baseUrl?: string,
  model?: string,
  capability?: ThinkingCapability,
): { style: ThinkingStyle; level: ThinkingLevel } | undefined {
  if (capability) return { style: capability.style, level: 'off' };
  if (looksDeepSeekEndpoint(baseUrl, model)) return { style: 'deepseek', level: 'off' };
  return undefined;
}

function looksDeepSeekEndpoint(baseUrl?: string, model?: string): boolean {
  return /deepseek\.com/i.test(baseUrl ?? '') || /^deepseek-/i.test((model ?? '').trim());
}

/** Extra request-body fields for one (style, level) pair. {} = send nothing extra. */
export function buildThinkingParams(style: ThinkingStyle, level: ThinkingLevel): Record<string, unknown> {
  switch (style) {
    case 'deepseek':
      return level === 'off'
        ? { thinking: { type: 'disabled' } }
        : {
            thinking: { type: 'enabled' },
            reasoning_effort: { low: 'low', medium: 'high', high: 'max' }[level],
          };
    case 'thinking_type':
      return { thinking: { type: level === 'off' ? 'disabled' : 'enabled' } };
    case 'enable_thinking':
      return level === 'off'
        ? { enable_thinking: false }
        : { enable_thinking: true, thinking_budget: { low: 1024, medium: 4096, high: 8192 }[level] };
    case 'reasoning_effort':
      return { reasoning_effort: level === 'off' ? 'none' : level };
  }
}
