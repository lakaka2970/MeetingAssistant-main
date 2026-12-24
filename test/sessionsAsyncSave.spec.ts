/**
 * P1-6: SessionStore.saveAsync — non-blocking, latest-wins coalescing, flush()
 * durability and no leftover tmp files.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../electron/sessions';
import type { SessionsFile } from '../shared/protocol';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mc-sess-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const snap = (name: string): SessionsFile => ({
  currentId: 's1',
  sessions: [{ id: 's1', name, createdAt: 1, turns: [] }],
});

describe('SessionStore.saveAsync', () => {
  it('coalesces rapid saves to the latest snapshot and leaves no tmp files', async () => {
    const file = join(dir, 'nested', 'sessions.json');
    const store = new SessionStore(file);
    const writes: Promise<void>[] = [];
    for (let i = 0; i < 15; i++) writes.push(store.saveAsync(snap(`name-${i}`)));
    await Promise.all(writes);
    await store.flush();

    const fresh = new SessionStore(file).load();
    expect(fresh.sessions[0].name).toBe('name-14');
    expect(readdirSync(join(dir, 'nested'))).toEqual(['sessions.json']);
  });
});
