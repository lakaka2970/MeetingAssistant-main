/**
 * P2: the prompt a cheap async LLM correction call sends. It must ask for the
 * corrected line only (no explanation), carry the recent lines as context, and
 * say to return the text unchanged when nothing needs fixing.
 */
import { describe, expect, it } from 'vitest';
import { buildCorrectMessages } from '../electron/llm/prompts';

describe('buildCorrectMessages', () => {
  it('asks for the corrected text only and includes the recent context', () => {
    const msgs = buildCorrectMessages('这里用了非极大值移植', ['上一句', '再上一句']);
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content).toMatch(/只输出|不要解释|only/i);
    const user = msgs[msgs.length - 1].content;
    expect(user).toContain('这里用了非极大值移植');
    expect(user).toContain('上一句');
  });

  it('works without any recent context', () => {
    const msgs = buildCorrectMessages('这里用了非极大值移植');
    expect(msgs.length).toBeGreaterThanOrEqual(2);
    expect(msgs[msgs.length - 1].content).toContain('这里用了非极大值移植');
  });

  it('handles an empty text without crashing', () => {
    expect(() => buildCorrectMessages('')).not.toThrow();
  });
});
