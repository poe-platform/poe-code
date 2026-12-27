import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Bash 5.2.21 prints the unassigned array declaration, then crashes while
// returning from the function. The durable shell preserves the declaration and
// restores its caller normally.
for (const name of ['BASHPID', 'LINENO', 'BASH_SUBSHELL']) for (const kind of ['a', 'A']) for (const restore of [false, true]) {
  test(`unset inherited ${name} converts to an unassigned ${kind} array, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    const source = `f(){ local -I ${name}; unset ${name}; declare -${kind} ${name}; declare -p ${name}; }; f`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), `declare -${kind}${name === 'BASHPID' ? 'i' : ''} ${name}\n`);
      assert.equal(execution.result.stderr.length, 0);
      const value = JSON.parse(execution.snapshot()).variables[name];
      assert.equal(value.kind, name === 'BASHPID' ? 'pid' : name === 'LINENO' ? 'line' : 'subshell');
      assert.equal(value.unassigned, undefined);
    } finally { await fs.destroy(); }
  });
}
