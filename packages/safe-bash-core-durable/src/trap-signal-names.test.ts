import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded from Bash in the C locale; no native reference runs in this suite.
for (const [operand, canonical] of [
  ['term', 'SIGTERM'], ['sigterm', 'SIGTERM'], ['SigUsr1', 'SIGUSR1'],
  ['SIGterm', 'SIGTERM'], ['sigTERM', 'SIGTERM'], ['exit', 'EXIT'], ['ExIt', 'EXIT'],
  ['015', 'SIGTERM'], ['00', 'EXIT'],
]) test(`trap accepts and resets the signal spelling ${operand} across checkpoints`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `trap : ${operand}; trap -p ${operand}; trap ${operand}; trap -p`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), `trap -- ':' ${canonical}\n`);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const operand of ['SIGEXIT', 'sigexit', 'SIG0', 'SIG15', 'sig15', 'sıgterm', 'ſigterm'])
  test(`trap rejects the signal spelling ${operand} while retaining valid operands`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    const source = `trap : USR1 ${operand}; status=$?; trap -p; exit "$status"`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 250 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
      assert.equal(new TextDecoder().decode(execution.result.stdout), "trap -- ':' SIGUSR1\n");
      assert.equal(new TextDecoder().decode(execution.result.stderr), `trap: ${operand}: invalid signal specification\n`);
    } finally { await fs.destroy(); }
  });
