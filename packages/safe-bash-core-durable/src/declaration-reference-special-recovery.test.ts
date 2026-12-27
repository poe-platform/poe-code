import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const restore of [false, true]) test(`declaration subscript rejection survives a signal, restore=${restore}`, async () => {
  const source = 'declare -n x="target[-1]"; trap "target=(signal)" USR1; declare -a x=new; printf "status:%s|" "$?"; declare -p target';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-error') {
        assert.equal(event.message, 'target[-1]: bad array subscript');
        interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -a target=([0]="signal")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'target[-1]: bad array subscript\n');
  } finally { await fs.destroy(); }
});

test('readonly reference keeps its prepared protection through restore', async () => {
  const source = 'declare -n x="target[2]"; readonly -a x=value; declare -p target';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-reference') {
        const state = JSON.parse(execution.snapshot());
        assert.ok(state.readonlyVariables.includes('target'));
        assert.deepEqual(state.variables.target, { kind: 'indexed', elements: [] });
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -ar target=()\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), "target: readonly variable\nreadonly: `target[2]': not a valid identifier\n");
  } finally { await fs.destroy(); }
});

test('declaration selects associative keys before running their host substitution once', async () => {
  const source = 'declare -n x=\'target[$(key)]\'; declare -A x=value; declare -p target';
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('slot')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -A target=([slot]="value" )\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
