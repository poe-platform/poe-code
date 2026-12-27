import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const limit of [2, 3]) test(`command write admission counts actual bytes before retaining a shadowed view, limit=${limit}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Uint8Array.of(0, 255, 65);
  let inspected = false, called = 0;
  Object.defineProperties(bytes, {
    length: { get: () => { inspected = true; return 0; } },
    byteLength: { get: () => { inspected = true; return 0; } },
    [Symbol.iterator]: { value: function* () { inspected = true; yield 99; } },
  });
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    called++;
    try { await context.stdout.write(bytes); } catch { /* Failed admission must remain fatal. */ }
    return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution('emit', { fs, commands, limits: { maxPendingBytes: limit } });
  try {
    if (limit < 3) {
      await assert.rejects(execution.run(), /Pending command IO limit/);
      assert.equal(execution.executionState, 'failed');
      assert.equal(execution.result.stdout.length, 0);
    } else {
      while ((await execution.step()).kind !== 'before-command-write') {}
      const checkpoint = execution.snapshot();
      assert.equal(JSON.parse(checkpoint).pendingBytes, 3);
      bytes.fill(9);
      execution = DurableExecution.restore('emit', checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      await execution.run();
      assert.deepEqual(Array.from(execution.result.stdout), [0, 255, 65]);
      assert.equal(JSON.parse(execution.snapshot()).pendingBytes, 0);
    }
    assert.equal(called, 1);
    assert.equal(inspected, false, 'byte admission must use the view storage');
  } finally { await fs.destroy(); }
});

for (const realm of ['local', 'foreign'] as const) test(`command writes preserve a byte view offset and length, realm=${realm}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes: Uint8Array = realm === 'local'
    ? Buffer.from([9, 1, 255, 8]).subarray(1, 3)
    : runInNewContext('Uint8Array.from([9, 1, 255, 8]).subarray(1, 3)');
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    await context.stderr.write(bytes); return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('emit', { fs, commands, limits: { maxPendingBytes: 2 } });
    await execution.run();
    assert.deepEqual(Array.from(execution.result.stderr), [1, 255]);
    assert.equal(JSON.parse(execution.snapshot()).pendingBytes, 0);
  } finally { await fs.destroy(); }
});

test('a detached command write fails without retaining output or a reservation', async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(3);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('emit', { fs, commands });
    await assert.rejects(execution.run(), TypeError);
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});
