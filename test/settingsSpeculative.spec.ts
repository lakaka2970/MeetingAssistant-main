/**
 * P0-1: speculative answering ships ON, but only for profiles that never chose.
 *
 * The trap this pins: the default change alone did nothing on any existing
 * machine. `mergeWithDefaults` spreads the stored file over the defaults, and
 * the stored file already said `speculativeAsk: false` — written when false was
 * the default, not chosen by the user. Flipping the default is therefore a
 * silent no-op, and flipping the stored value unconditionally would override a
 * user who deliberately turned it off.
 *
 * The one-shot marker separates the two: absent = the file predates this
 * decision (safe to adopt the new default), present = the value is the user's
 * own answer and is never touched again.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SettingsStore,
  defaultSettings,
  mergeSettingsWithDefaults,
  plainCipher,
} from '../electron/settings';
import type { SettingsFile } from '../shared/protocol';

describe('llm.speculativeAsk default', () => {
  it('is on for a fresh profile', () => {
    expect(defaultSettings('win32').llm.speculativeAsk).toBe(true);
  });
});

describe('speculativeAsk one-shot migration', () => {
  it('adopts the new default for a pre-marker profile that stored false', () => {
    const base = defaultSettings('win32');
    const out = mergeSettingsWithDefaults(
      { version: 2, llm: { ...base.llm, speculativeAsk: false } },
      base,
    );
    expect(out.llm.speculativeAsk).toBe(true);
    expect(out.llm.speculativeAskMigrated).toBe(true);
  });

  it('adopts the default for a pre-marker profile that stored true', () => {
    const base = defaultSettings('win32');
    const out = mergeSettingsWithDefaults({ version: 2, llm: { ...base.llm, speculativeAsk: true } }, base);
    expect(out.llm.speculativeAsk).toBe(true);
    expect(out.llm.speculativeAskMigrated).toBe(true);
  });

  it('never overrides an explicit choice made after the marker was written', () => {
    const base = defaultSettings('win32');
    const out = mergeSettingsWithDefaults(
      { version: 2, llm: { ...base.llm, speculativeAsk: false, speculativeAskMigrated: true } },
      base,
    );
    expect(out.llm.speculativeAsk).toBe(false);
    expect(out.llm.speculativeAskMigrated).toBe(true);
  });

  it('keeps an explicit true after the marker as well', () => {
    const base = defaultSettings('win32');
    const out = mergeSettingsWithDefaults(
      { version: 2, llm: { ...base.llm, speculativeAsk: true, speculativeAskMigrated: true } },
      base,
    );
    expect(out.llm.speculativeAsk).toBe(true);
  });

  it('a file with no llm section at all lands on the default without a marker rewrite', () => {
    const out = mergeSettingsWithDefaults({ version: 2 }, defaultSettings('win32'));
    expect(out.llm.speculativeAsk).toBe(true);
    // nothing to preserve, so nothing to mark: the value is already the default
    expect(out.llm.speculativeAskMigrated).toBeUndefined();
  });
});

describe('SettingsStore boot behaviour', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mc-spec-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (file: Partial<SettingsFile>): void =>
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(file), 'utf8');
  const read = (): SettingsFile =>
    JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as SettingsFile;

  it('migrates an old profile once and writes the marker back', () => {
    const base = defaultSettings('win32');
    write({ version: 2, llm: { ...base.llm, speculativeAsk: false } });
    const store = new SettingsStore(join(dir, 'settings.json'), plainCipher);
    expect(store.data.llm.speculativeAsk).toBe(true);
    expect(store.migratedDefaults).toBe(true);
    // written back, or the next boot would migrate again
    expect(read().llm.speculativeAskMigrated).toBe(true);
    expect(read().llm.speculativeAsk).toBe(true);
  });

  it('honours a subsequent explicit off across a reboot', () => {
    const base = defaultSettings('win32');
    write({ version: 2, llm: { ...base.llm, speculativeAsk: false } });
    const first = new SettingsStore(join(dir, 'settings.json'), plainCipher);
    first.applyPatch({ llm: { speculativeAsk: false } });
    first.save();

    const second = new SettingsStore(join(dir, 'settings.json'), plainCipher);
    expect(second.data.llm.speculativeAsk).toBe(false);
    expect(second.migratedDefaults).toBe(false); // nothing left to migrate
  });

  it('persists the marker for a profile that already stored true', () => {
    // loadFromDisk only reported a migration when the value CHANGED, so a
    // pre-marker profile that happened to store `true` never got the marker
    // written — and the migration branch re-evaluated on every boot. Harmless
    // today, but it defeats the invariant and a future default flip would
    // silently move that profile.
    const base = defaultSettings('win32');
    write({ version: 2, llm: { ...base.llm, speculativeAsk: true } });
    const store = new SettingsStore(join(dir, 'settings.json'), plainCipher);
    expect(store.migratedDefaults).toBe(true);
    expect(read().llm.speculativeAskMigrated).toBe(true);
  });

  it('does not touch a file that already carries the marker', () => {
    const base = defaultSettings('win32');
    write({ version: 2, llm: { ...base.llm, speculativeAsk: false, speculativeAskMigrated: true } });
    const store = new SettingsStore(join(dir, 'settings.json'), plainCipher);
    expect(store.data.llm.speculativeAsk).toBe(false);
    expect(store.migratedDefaults).toBe(false);
  });
});

