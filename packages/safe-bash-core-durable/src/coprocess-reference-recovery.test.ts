import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const key of ['-1', '@', '*']) for (const restore of [false, true]) test(`coprocess rejection preserves its job through signal recovery: ${key}, restore=${restore}`, async () => {
  const source = `declare -n worker_PID='arr[${key}]'; trap 'arr=(signal)' USR1; coproc worker { read -r x; }; saved=$!; printf 'done\n' >&60; wait "$saved"; printf 'wait:%s|' "$?"; declare -p arr`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-error') {
        assert.equal(event.message, `arr[${key}]: bad array subscript`);
        const saved = JSON.parse(execution.snapshot()); saved.frames.at(-1).unreadable = false;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
        interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'wait:0|declare -a arr=([0]="signal")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), `arr[${key}]: bad array subscript\n`);
    const saved = JSON.parse(execution.snapshot());
    assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {}); assert.deepEqual(saved.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});

test('termination after rejected PID publication cleans up the coprocess through restore', async () => {
  const source = "declare -n worker_PID='arr[-1]'; coproc worker { read -r x; }; wait";
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-error') { interrupted = true; execution.deliverSignal('TERM'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 143);
    assert.equal(execution.result.stderr.length, 0);
    const saved = JSON.parse(execution.snapshot());
    assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {}); assert.deepEqual(saved.retainedEndpoints, []);
    assert.equal(saved.variables.arr, undefined);
  } finally { await fs.destroy(); }
});
