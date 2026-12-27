import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('getopts rejects forged scan results, cursors, and integer binding metadata before execution', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'getopts a: selected -avalue', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 50; count++) if ((await execution.step()).kind === 'before-getopts-assignment') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['cursor', 'index', 'offset', 'integer', 'result', 'option', 'argument', 'diagnostic', 'start', 'phase', 'status', 'reset']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'cursor') state.getopts = null;
      if (mutation === 'index') state.getopts.index = -1;
      if (mutation === 'offset') state.getopts.active = { argument: 0, offset: 0 };
      if (mutation === 'integer') state.integers = 'yes';
      if (mutation === 'result') frame.result.cursor.index++;
      if (mutation === 'option') frame.result.option = 'z';
      if (mutation === 'argument') frame.result.argument = 'forged';
      if (mutation === 'diagnostic') frame.result.diagnostic = 'forged';
      if (mutation === 'start') frame.start.index = -1;
      if (mutation === 'phase') frame.phase = 'scan';
      if (mutation === 'status') frame.status = 1;
      if (mutation === 'reset') frame.reset = 1;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('integer conversion snapshots retain side effects and reject forged converted values', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=0; OPTIND="x++ + 1"; getopts a selected -a';
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-integer-write') {
        checked = true;
        const state = JSON.parse(execution.snapshot()); state.frames.at(-2).integer.value = '999';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(checked, true);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.x, '1'); assert.equal(state.variables.selected, 'a');
  } finally { await fs.destroy(); }
});

test('a signal between getopts publications changes the next scan without replaying the current option', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap 'OPTIND=1' USR1; set -- -ab; getopts ab first; getopts ab second";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-getopts-assignment' && event.name === 'OPTARG') {
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.first, 'a'); assert.equal(state.variables.second, 'a');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('getopts null array elements retain keys and can be overwritten after restoration', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'OPTARG=(old keep); getopts a selected -a; keys=${!OPTARG[*]}; count=${#OPTARG[@]}; absent=${OPTARG-unset}; OPTARG=next; declare -p OPTARG';
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 230 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      if (!checked && state.variables.OPTARG?.nullElements) {
        checked = true;
        for (const nullElements of [['missing'], ['1'], ['0', '0'], []]) {
          const forged = JSON.parse(snapshot); forged.variables.OPTARG.nullElements = nullElements;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(checked, true);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.keys, '0 1'); assert.equal(state.variables.count, '2'); assert.equal(state.variables.absent, 'unset');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a OPTARG=([0]="next" [1]="keep")\n');
  } finally { await fs.destroy(); }
});

test('getopts keeps command and arithmetic ceilings across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'getopts ab first -ab; getopts ab second -ab', execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 1 } });
  try {
    for (let count = 0; count < 60; count++) if ((await execution.step()).kind === 'after-command') break;
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxCommands: 99 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal(JSON.parse(restored.snapshot()).variables.first, 'a');
    await assert.rejects(restored.run(), /command limit/i);
    const arithmetic = new DurableExecution('OPTIND=1+2', { fs, commands, limits: { maxArithmeticSteps: 1 } });
    for (let count = 0; count < 30; count++) if ((await arithmetic.step()).kind === 'before-integer-value') break;
    const resumed = DurableExecution.restore('OPTIND=1+2', arithmetic.snapshot(), { fs, commands, limits: { maxArithmeticSteps: 999 }, fileOpenings: arithmetic.fileOpenings, predicateChecks: arithmetic.predicateChecks, directoryChecks: arithmetic.directoryChecks, descriptorResolutions: arithmetic.descriptorResolutions, globStats: arithmetic.globStats, directoryOpenings: arithmetic.directoryOpenings });
    await assert.rejects(resumed.run(), /arithmetic.*limit/i);
  } finally { await fs.destroy(); }
});
