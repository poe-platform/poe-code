import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const source of ['probe', 'set -o pipefail; probe | :', 'probe & wait $!']) {
  for (const restore of [false, true]) test(`command completion retains the status it validated, restore=${restore}: ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let calls = 0, reads = 0;
    const commands = new CommandRegistry([{ name: 'probe', execute: () => {
      calls++; return { get exitCode() { return ++reads === 1 ? 7 : 300; } };
    } }]);
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 7);
      assert.equal(calls, 1);
      assert.equal(reads, 1);
    } finally { await fs.destroy(); }
  });
}

for (const restore of [false, true]) test(`execfail retains the selected launch result, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let reads = 0, calls = 0, continued = 0;
  const commands = new CommandRegistry([
    { name: 'probe', execute: () => { calls++; return { exitCode: 127, get launchFailure() { return ++reads === 1; } }; } },
    { name: 'after', execute: () => { continued++; return { exitCode: 0 }; } },
  ]);
  const source = 'shopt -s execfail; exec probe; after';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(calls, 1); assert.equal(reads, 1); assert.equal(continued, 1);
  } finally { await fs.destroy(); }
});

test('an invalid status fails before observing launch metadata', async () => {
  const fs = createMemoryFuseFileSystem();
  let statusReads = 0, launchReads = 0;
  const commands = new CommandRegistry([{ name: 'probe', execute: () => ({
    get exitCode() { statusReads++; return 300; },
    get launchFailure() { launchReads++; return true; },
  }) }]);
  const execution = new DurableExecution('probe', { fs, commands });
  try {
    await assert.rejects(execution.run(), /Exit status must be an integer/);
    assert.equal(statusReads, 1); assert.equal(launchReads, 0);
    assert.equal(execution.executionState, 'failed');
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});
