/**
 * P0-1 / P1-4 / P1-5 / P1-6: turn cancellation & history isolation, reference
 * stability for React.memo, debounce windows and speculative key consistency.
 */
import { describe, expect, it } from 'vitest';
import { buildTurnHistory, updateTurnInSessions, type TurnLike } from '../shared/sessionTurns';
import { debounceWindowFor } from '../shared/speculativeAsk';
import { SpeculativeCache, specKey } from '../electron/rag/speculative';

const turn = (id: string, patch: Partial<TurnLike> = {}): TurnLike => ({
  id,
  kind: 'continuous',
  label: `q-${id}`,
  text: `a-${id}`,
  status: 'done',
  ...patch,
});

describe('updateTurnInSessions', () => {
  it('keeps untouched session references and ignores late events on cancelled turns', () => {
    const s1 = { id: 's1', turns: [turn('t1', { status: 'cancelled', text: 'half' })] };
    const s2 = { id: 's2', turns: [turn('t2')] };
    const list = [s1, s2];
    const afterLate = updateTurnInSessions(list, 't1', (t) => ({ ...t, text: t.text + 'MORE' }));
    expect(afterLate).toBe(list); // exact same array reference — zero re-render

    const unknown = updateTurnInSessions(list, 'missing', (t) => ({ ...t, text: 'x' }));
    expect(unknown).toBe(list);
  });

  it('only maps the owning session and target turn', () => {
    const tA = turn('t1');
    const tB = turn('t2');
    const s1 = { id: 's1', turns: [tA, tB] };
    const s2 = { id: 's2', turns: [turn('t3')] };
    const list = [s1, s2];
    const next = updateTurnInSessions(list, 't2', (t) => ({ ...t, text: 'updated' }));
    expect(next).not.toBe(list);
    expect(next[1]).toBe(s2); // untouched session ref preserved
    expect(next[0].turns[0]).toBe(tA); // untouched sibling turn ref preserved
    expect(next[0].turns[1].text).toBe('updated');
  });
});

describe('buildTurnHistory', () => {
  it('excludes cancelled, error, partial and translate turns', () => {
    const h = buildTurnHistory([
      turn('1', { label: 'clean' }),
      turn('2', { status: 'cancelled', label: 'cancelled-q' }),
      turn('3', { status: 'error', label: 'err-q' }),
      turn('4', { partial: true, label: 'partial-q' }),
      turn('5', { kind: 'translate', label: 'tr-q' }),
      turn('6', { label: 'clean2' }),
    ]);
    expect(h.map((x) => x.content)).toEqual(['clean', 'a-1', 'clean2', 'a-6']);
  });
});

describe('debounceWindowFor & speculative keys', () => {
  it('shortens only heuristic-confirmed answer windows', () => {
    expect(debounceWindowFor('answer')).toBe(650);
    expect(debounceWindowFor(undefined)).toBe(1100);
    expect(debounceWindowFor('skip')).toBe(1100);
  });

  it('normalizes width/punctuation/case in specKey and supports delete/clear', () => {
    expect(specKey('s', 'Java  并发？')).toBe(specKey('s', 'java 并发'));
    expect(specKey('s1', 'q')).not.toBe(specKey('s2', 'q'));
    const c = new SpeculativeCache<number>();
    c.set(specKey('s', 'q'), Promise.resolve(1));
    c.delete(specKey('s', 'q'));
    expect(c.get(specKey('s', 'q'))).toBeUndefined();
    c.set(specKey('s', 'q2'), Promise.resolve(2));
    c.clear();
    expect(c.get(specKey('s', 'q2'))).toBeUndefined();
  });
});
