import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

test('mixed array snapshots retain both requested types', async () => {
  const source = 'declare -Aa x=value';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 60; count++) if ((await execution.step()).kind === 'before-declaration') break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.equal(state.frames.at(-1).arrayKind, 'associative');
    assert.equal(state.frames.at(-1).indexedSet, true);
    for (const mutation of ['missing-indexed', 'false-indexed', 'selected-kind', 'unset']) {
      const saved = JSON.parse(snapshot), frame = saved.frames.at(-1);
      if (mutation === 'missing-indexed') delete frame.indexedSet;
      if (mutation === 'false-indexed') frame.indexedSet = false;
      if (mutation === 'selected-kind') frame.arrayKind = 'indexed';
      if (mutation === 'unset') frame.indexedUnset = true;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i, mutation);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    await execution.run();
    assert.equal(execution.result.exitCode, 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'declare: x: cannot convert associative to indexed array\n');
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.x, { kind: 'associative', elements: [] });
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`mixed array conversion after a signal, restore=${restore}`, async () => {
  const source = 'declare -A x=([key]=old); trap "unset x; x=(signal)" USR1; declare -aA x=changed; printf "status:%s|" "$?"; declare -p x';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-declaration' && event.argument === 'x=changed') {
        interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -a x=([0]="signal")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'declare: x: cannot convert indexed to associative array\n');
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

test('compound conversion errors retain their selected type through a signal', async () => {
  const source = 'x=(old); trap "unset x; declare -A x=([key]=signal)" USR1; declare -Aa x=(key value); printf bad';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-error') {
        assert.equal(event.message, 'x: cannot convert indexed to associative array\n');
        const snapshot = execution.snapshot();
        for (const value of [undefined, 'associative', false]) {
          const state = JSON.parse(snapshot); state.frames.at(-1).conversion = value;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
        }
        interrupted = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 1);
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'x: cannot convert indexed to associative array\n');
  } finally { await fs.destroy(); }
});
