import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const stream of ['stdout', 'stderr'] as const) for (const iterator of [false, true]) {
  test(`live ${stream} rejects arrays without invoking their iterator, iterator=${iterator}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let observations = 0, continued = 0;
    const bytes: number[] = [];
    if (iterator) bytes[Symbol.iterator] = function* () { observations++; yield 65; yield 66; yield 67; return undefined; };
    const commands = new CommandRegistry([
      { name: 'emit', execute: async context => {
        try { await context[stream].write(bytes as unknown as Uint8Array); } catch { /* Invalid IO remains fatal even when caught. */ }
        return { exitCode: 0 };
      } },
      { name: 'after', execute: () => { continued++; return { exitCode: 0 }; } },
    ]);
    const execution = new DurableExecution('emit; after', { fs, commands, limits: { maxPendingBytes: 0 } });
    try {
      await assert.rejects(execution.run(), /Command output must be a Uint8Array/);
      assert.equal(execution.executionState, 'failed');
      assert.equal(observations, 0); assert.equal(continued, 0);
      assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
      assert.equal(execution.invocations.size, 0);
    } finally { await fs.destroy(); }
  });
}
