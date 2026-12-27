import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const kind of ['plain', 'buffer', 'foreign'] as const) test(`stdin captures actual byte storage before pause, kind=${kind}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes: Uint8Array = kind === 'buffer' ? Buffer.from([9, 0, 255, 65, 8]).subarray(1, 4)
    : kind === 'foreign' ? runInNewContext('Uint8Array.of(9, 0, 255, 65, 8).subarray(1, 4)') : Uint8Array.of(9, 0, 255, 65, 8).subarray(1, 4);
  let observations = 0, calls = 0;
  Object.defineProperties(bytes, {
    length: { get: () => { observations++; return 0; } },
    [Symbol.iterator]: { value: function* () { observations++; yield 99; } },
  });
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution('copy', { fs, commands, stdin: bytes });
    Uint8Array.prototype.fill.call(bytes, 7);
    for (let count = 0; count < 30 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore('copy', execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(Array.from(execution.result.stdout), [0, 255, 65]);
    assert.equal(calls, 1); assert.equal(observations, 0);
  } finally { await fs.destroy(); }
});

for (const kind of ['plain', 'buffer', 'foreign'] as const) test(`binary shell source uses its byte storage for parsing and restore identity, kind=${kind}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const original = Uint8Array.of(101, 109, 105, 116, 32, 35, 32, 255);
  const source: Uint8Array = kind === 'buffer' ? Buffer.from(original)
    : kind === 'foreign' ? runInNewContext('Uint8Array.of(101, 109, 105, 116, 32, 35, 32, 255)') : original.slice();
  let observations = 0, calls = 0;
  Object.defineProperty(source, Symbol.iterator, { value: function* () { observations++; yield* new TextEncoder().encode('wrong'); } });
  const commands = new CommandRegistry([{ name: 'emit', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    assert.deepEqual(JSON.parse(execution.snapshot()).source, Array.from(original));
    for (let count = 0; count < 30 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    source.fill(0);
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1); assert.equal(observations, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).source, Array.from(original));
  } finally { await fs.destroy(); }
});
