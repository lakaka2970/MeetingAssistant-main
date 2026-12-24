import { describe, expect, it } from 'vitest';
import { computeOverlayProtection } from '../shared/stealthPassthrough';

describe('computeOverlayProtection', () => {
  it('enables pass-through whenever content protection is active and setting is on', () => {
    expect(
      computeOverlayProtection({
        stealthSetting: true,
        capturing: false,
        passThroughSetting: true,
        interactMode: false,
      }),
    ).toEqual({ contentProtection: true, passThrough: true });
  });

  it('forces pass-through during transcription even when manual stealth toggle is off', () => {
    expect(
      computeOverlayProtection({
        stealthSetting: false,
        capturing: true,
        passThroughSetting: true,
        interactMode: false,
      }),
    ).toEqual({ contentProtection: true, passThrough: true });
  });

  it('temporary interact mode keeps content protection ON but lets mouse operate the overlay', () => {
    expect(
      computeOverlayProtection({
        stealthSetting: true,
        capturing: true,
        passThroughSetting: true,
        interactMode: true,
      }),
    ).toEqual({ contentProtection: true, passThrough: false });
  });

  it('never turns on pass-through when both protection and pass-through preference are off', () => {
    expect(
      computeOverlayProtection({
        stealthSetting: false,
        capturing: false,
        passThroughSetting: false,
        interactMode: false,
      }),
    ).toEqual({ contentProtection: false, passThrough: false });
  });

  it('respects passThroughSetting=false while keeping contentProtection on', () => {
    expect(
      computeOverlayProtection({
        stealthSetting: true,
        capturing: false,
        passThroughSetting: false,
        interactMode: false,
      }),
    ).toEqual({ contentProtection: true, passThrough: false });
  });
});
