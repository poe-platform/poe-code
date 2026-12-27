import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const position of ['known', 'unknown'] as const) test(`append captures its position receipt once across restoration, position=${position}`, async () => {
  const fs = createMemoryFuseFileSystem(), append = fs.append!.bind(fs);
  let observations = 0, writes = 0, calls = 0;
  fs.append = async (...args) => {
    const receipt = await append(...args); writes++;
    let reads = 0;
    return Object.defineProperty({ count: receipt.count }, 'position', { get() {
      observations++; reads++;
      return position === 'unknown' ? undefined : reads === 1 ? receipt.position : -1n;
    } });
  };
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    calls++; await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 };
  } }]);
  const source = '{ emit; emit; } >>/output';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(writes, 2); assert.equal(calls, 2); assert.equal(observations, 2);
    assert.deepEqual(Array.from(await readFuseFile(fs, '/output')), [65, 65]);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const position of [-1n, 9223372036854775808n, 1, '1', null, { toString: () => '1' }]) test(`append rejects an invalid position receipt before another effect, position=${String(position)}`, async () => {
  const fs = createMemoryFuseFileSystem(), append = fs.append!.bind(fs);
  let calls = 0;
  fs.append = async (...args) => ({ count: (await append(...args)).count, position: position as bigint });
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    calls++; await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('{ emit; emit; } >>/output', { fs, commands });
  try {
    await assert.rejects(execution.run(), { code: 'EIO' });
    assert.equal(calls, 1); assert.equal(execution.executionState, 'failed');
    assert.equal(execution.files.size, 0); assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

for (const count of [0, -1, 2, 0.5, NaN]) test(`append validates its count before observing position, count=${count}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let observations = 0;
  fs.append = async () => ({ count, get position(): never { observations++; throw new Error('Position must not be observed'); } });
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('emit >>/output', { fs, commands });
  try {
    await assert.rejects(execution.run(), { code: 'EIO' });
    assert.equal(observations, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
