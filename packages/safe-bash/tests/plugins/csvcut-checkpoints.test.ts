import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from '../../src/contracts/command.js';
import { registerInternalYieldCheckpoint } from '../../src/contracts/yield.js';
import { csvcutCommand } from '../../src/commands/csvcut/index.js';

test('published csvcut preserves the shell runtime checkpoint and retires denied input', async () => {
  const parent = new AbortController();
  const denied = new Error('parent budget denied');
  let calls = 0, retired = 0, writes = 0;
  registerInternalYieldCheckpoint(parent.signal, () => { calls++; throw denied; });
  const context = {
    command: 'csvcut', args: [], cwd: '/', env: {}, fs: {}, signal: parent.signal,
    stdin: (async function* () {
      try { yield new TextEncoder().encode('a\nx\n'); }
      finally { retired++; }
    })(),
    stdout: { async write() { writes++; } },
    stderr: { async write() { writes++; } }
  } as unknown as CommandContext;
  await assert.rejects(Promise.resolve(csvcutCommand.execute(context)), error => error === denied);
  assert.equal(calls, 1);
  assert.equal(retired, 1);
  assert.equal(writes, 0);
});
