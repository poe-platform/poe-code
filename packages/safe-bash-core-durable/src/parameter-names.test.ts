import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('parameter name expansion sorts matching names and preserves star/at quoting across restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `pre_z=1; pre_A=2; pre_=; pre_b=3; other=4; record "\${!pre_@}"; record "\${!pre_*}";
IFS=:; record "pre\${!pre_@}post" "\${!pre_*}"; IFS=; record "\${!pre_*}"; record \${!pre_*}; record "\${!missing@}" "\${!missing*}";
set -u; record "\${!missing@}" "\${!missing*}"; unset IFS; record \${!pre_@} \${!pre_*}`;
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows, [['pre_', 'pre_A', 'pre_b', 'pre_z'], ['pre_ pre_A pre_b pre_z'],
        ['prepre_', 'pre_A', 'pre_b', 'pre_zpost', 'pre_:pre_A:pre_b:pre_z'], ['pre_pre_Apre_bpre_z'], ['pre_pre_Apre_bpre_z'], [''], [''],
        ['pre_', 'pre_A', 'pre_b', 'pre_z', 'pre_', 'pre_A', 'pre_b', 'pre_z']]);
    }
  } finally { await fs.destroy(); }
});

test('name expansion observes local and prefix environments without exposing function names or invalid imported keys', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args, context.env.pre_list ?? '']); return { exitCode: 0 }; } }]);
  const source = `pre_fn() { :; }; pre_a=one; f() { local pre_local=two; record "\${!pre_@}"; (pre_child=three; record "\${!pre_@}"); }; f;
pre_new=one pre_list=\${!pre_@} record "\${!pre_@}"; record "\${!pre_@}"; export pre_export=; record "\${!pre_@}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, env: { 'pre_invalid-name': 'x', pre_imported: 'x' } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['pre_a', 'pre_imported', 'pre_local', ''], ['pre_a', 'pre_child', 'pre_imported', 'pre_local', ''],
      ['pre_a', 'pre_imported', 'pre_a pre_imported pre_new'], ['pre_a', 'pre_imported', ''], ['pre_a', 'pre_export', 'pre_imported', '']]);
  } finally { await fs.destroy(); }
});

test('selected variable names survive signals and malformed name snapshots reject before effects', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'unset pre_a; pre_c=3' USR1; pre_a=1; pre_b=2; record "\${!pre_@}"; record "\${!pre_@}"`;
  let signalled = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'parameter-leave' && event.name === 'pre_' && !signalled) {
        signalled = true;
        const checkpoint = execution.snapshot();
        for (const names of [['wrong'], ['pre_b', 'pre_a'], ['pre_a', 'pre_a'], ['pre_invalid-name']]) {
          const invalid = JSON.parse(checkpoint); invalid.frames.at(-1).operands = names;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
        execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(signalled, true);
    assert.deepEqual(rows, [['pre_a', 'pre_b'], ['pre_b', 'pre_c']]);
  } finally { await fs.destroy(); }
});

test('name enumeration consumes the saved work budget and rejects unsupported name-list syntax', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `pre_a=1; pre_b=2; effect "\${!pre_@}"; effect "\${!pre_@}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'parameter-leave') { /* Save completed enumeration. */ }
    const checkpoint = execution.snapshot(), state = JSON.parse(checkpoint);
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxPatternSteps: state.patternSteps } });
    await assert.rejects(execution.run(), /pattern work limit/i);
    assert.equal(effects, 1);
    for (const suffix of ['${!pre_@']) {
      assert.throws(() => new DurableExecution('effect; effect '+suffix, { fs, commands }), SyntaxError, suffix);
    }
  } finally { await fs.destroy(); }
});
