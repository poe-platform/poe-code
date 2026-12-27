import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const restore of [false, true]) test(`invalid export subscript remains rejected after a signal, restore=${restore}`, async () => {
  const source = 'declare -n x="target[-1]"; trap "target=(signal)" USR1; export -a x=new; printf "status:%s|" "$?"; declare -p target';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-error') {
        assert.equal(event.message, 'target[-1]: bad array subscript');
        const snapshot = execution.snapshot();
        for (const mutation of ['readable', 'kind', 'key']) {
          const saved = JSON.parse(snapshot), frame = saved.frames.at(-1);
          if (mutation === 'readable') frame.unreadable = false;
          if (mutation === 'kind') frame.arrayKind = 'associative';
          if (mutation === 'key') frame.key = null;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
        }
        interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -ax target=([0]="signal")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), "target[-1]: bad array subscript\nexport: `target[-1]': not a valid identifier\n");
  } finally { await fs.destroy(); }
});

test('export command substitution keys execute once across restores', async () => {
  const source = 'declare -n x=\'target[$(key)]\'; export -A x=value; declare -p target';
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
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -Ax target=([slot]="value" )\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), "export: `target[$(key)]': not a valid identifier\n");
  } finally { await fs.destroy(); }
});
