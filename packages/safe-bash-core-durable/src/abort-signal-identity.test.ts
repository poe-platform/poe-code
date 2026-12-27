import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution, type ExecutionOptions } from './index.js';

test('run removes its listener from the signal on which it registered', async () => {
  const fs = createMemoryFuseFileSystem(), first = new AbortController(), second = new AbortController();
  const options = { fs, commands: new CommandRegistry(), signal: first.signal };
  const execution = new DurableExecution(':', options);
  try {
    await execution.run({ onBoundary: () => { options.signal = second.signal; } });
    assert.equal(getEventListeners(first.signal, 'abort').length, 0);
    assert.equal(getEventListeners(second.signal, 'abort').length, 0);
  } finally { await fs.destroy(); }
});

for (const mode of ['run', 'step']) for (const failure of [false, true]) {
  test(`active scheduler cleanup retains the registered signal identity, mode=${mode}, failure=${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), first = new AbortController(), second = new AbortController();
    const reason = new Error('command failed');
    const options: ExecutionOptions = { fs, signal: first.signal, commands: new CommandRegistry([
      { name: 'swap', execute: () => { options.signal = second.signal; if (failure) throw reason; return { exitCode: 0 }; } },
    ]) };
    const execution = new DurableExecution('swap', options);
    const drive = async (): Promise<void> => {
      if (mode === 'run') await execution.run();
      else for (let count = 0; count < 30 && execution.executionState !== 'finished'; count++) await execution.step();
    };
    try {
      if (failure) await assert.rejects(drive(), error => error === reason);
      else await drive();
      assert.equal(execution.executionState, failure ? 'failed' : 'finished');
      assert.equal(getEventListeners(first.signal, 'abort').length, 0);
      assert.equal(getEventListeners(second.signal, 'abort').length, 0);
    } finally { await fs.destroy(); }
  });
}
