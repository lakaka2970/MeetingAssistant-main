/**
 * P0-2: persistent streaming is an opt-in A/B knob, never the default.
 *
 * The guide is explicit about why it stays off: local-VAD-closes-the-session is
 * what brought e2e from ~1850 ms down to 872–882 ms (server-side endpointing
 * decodes on 600 ms blocks and is slower). So the job here is the switch and
 * its guards, not a new default:
 *  - per-utterance (the default) must send the exact same run-task frame as
 *    before — this change is a no-op unless asked;
 *  - persistent adds the three service parameters that configure server-side
 *    endpointing (max_sentence_silence / heartbeat / multi_threshold_mode_enabled);
 *  - the session clock must stay bounded when a stream lives for hours.
 */
import { describe, expect, it } from 'vitest';
import { buildRunTaskPayload } from '../electron/asr/aliyunRealtimeEngine';
import {
  CLOCK_ANCHOR_WINDOW_MS,
  captureWallAt,
  recordPushedAudio,
  type StreamClock,
} from '../electron/asr/streamClock';
import { closesSessionOnVadSegment } from '../electron/asr/streamPolicy';

describe('buildRunTaskPayload — stream mode', () => {
  it('leaves per-utterance frames byte-identical to the pre-P0-2 shape', () => {
    const frame = buildRunTaskPayload(
      { baseUrl: 'wss://ws.cn-beijing.aliyuncs.com/api-ws/v1/inference', model: 'fun-asr-realtime' },
      't1',
      { language: 'chinese' },
    ) as { payload: { parameters: Record<string, unknown> } };
    expect(frame.payload.parameters).toEqual({
      format: 'pcm',
      sample_rate: 16000,
      language_hints: ['zh'],
    });
  });

  it('adds the endpointing parameters only in persistent mode', () => {
    const frame = buildRunTaskPayload(
      { baseUrl: 'wss://ws.cn-beijing.aliyuncs.com/api-ws/v1/inference', model: 'fun-asr-realtime' },
      't1',
      { streamMode: 'persistent' },
    ) as { payload: { parameters: Record<string, unknown> } };
    const p = frame.payload.parameters;
    // fun-asr's range is 200–6000 ms; the default 1300 would make a persistent
    // sentence slower than the local 300 ms hangover it replaces
    expect(p.max_sentence_silence).toBeGreaterThanOrEqual(200);
    expect(p.max_sentence_silence).toBeLessThanOrEqual(6000);
    expect(p.heartbeat).toBe(true);
    expect(p.multi_threshold_mode_enabled).toBe(true);
  });

  it('does not add them for an explicit per-utterance mode', () => {
    const frame = buildRunTaskPayload(
      { baseUrl: 'wss://ws.cn-beijing.aliyuncs.com/api-ws/v1/inference', model: 'fun-asr-realtime' },
      't1',
      { streamMode: 'per-utterance' },
    ) as { payload: { parameters: Record<string, unknown> } };
    expect(frame.payload.parameters).not.toHaveProperty('max_sentence_silence');
    expect(frame.payload.parameters).not.toHaveProperty('heartbeat');
    expect(frame.payload.parameters).not.toHaveProperty('multi_threshold_mode_enabled');
  });
});

describe('closesSessionOnVadSegment', () => {
  it('keeps the status quo for the default and any unknown value', () => {
    expect(closesSessionOnVadSegment('per-utterance')).toBe(true);
    expect(closesSessionOnVadSegment(undefined)).toBe(true);
  });

  it('keeps the session open in persistent mode', () => {
    expect(closesSessionOnVadSegment('persistent')).toBe(false);
  });
});

describe('streamClock — bounded anchors for a long-lived session', () => {
  it('keeps only the recent window of anchors after hours of audio', () => {
    const clock: StreamClock = { anchors: [], pushedMs: 0 };
    // 2 hours of 100 ms frames = 72 000 anchors if nothing pruned them
    const frames = (2 * 60 * 60 * 1000) / 100;
    for (let i = 0; i < frames; i++) recordPushedAudio(clock, 100, i * 100);
    expect(clock.anchors.length).toBeLessThanOrEqual(
      Math.ceil(CLOCK_ANCHOR_WINDOW_MS / 100) + 2,
    );
    expect(clock.anchors.length).toBeGreaterThan(0);
    // and the most recent frame is still there
    expect(clock.anchors[clock.anchors.length - 1].audioMs).toBe(clock.pushedMs);
  });

  it('still resolves the wallclock of a sentence that just ended', () => {
    const clock: StreamClock = { anchors: [], pushedMs: 0 };
    for (let i = 1; i <= 20_000; i++) recordPushedAudio(clock, 100, i * 100);
    const epoch = 0;
    const ms = clock.pushedMs - 50; // this session's last 100 ms frame
    expect(captureWallAt(clock, epoch, ms)).toBe(20_000 * 100);
  });

  it('falls back to epoch + ms when the service time is past the last anchor', () => {
    const clock: StreamClock = { anchors: [], pushedMs: 0 };
    recordPushedAudio(clock, 100, 100);
    expect(captureWallAt(clock, 5000, 250)).toBe(5250);
  });
});
