import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('read -a clears old elements and preserves split fields at every assignment boundary', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `a=([7]=old); IFS=: read -ra a <<<'one::three:'; record "\${a[@]}" "\${!a[@]}";
    read -ra a <<<''; record "\${a[@]}"; a=(old); read -ra a -n 0; record "\${a[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let writes = 0;
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-assignment') writes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(writes >= 9);
    assert.deepEqual(rows, [['one','','three','0','1','2'], [], []]);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a, { kind: 'indexed', elements: [] });
  } finally { await fs.destroy(); }
});

test('read -a preserves raw bytes and rejects associative or invalid destinations without replacing them', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([]);
  const fixtures = [
    { source: "read -ra a <<<$'\\xff \\xfe'", value: { kind: 'indexed', elements: [['0',[255]], ['1',[254]]] }, status: 0 },
    { source: "declare -A a=([key]=value); read -ra a <<<'one two'", value: { kind: 'associative', elements: [['key','value']] }, status: 1 },
    { source: "a=(old); read -ra 'a[0]' <<<'one two'", value: { kind: 'indexed', elements: [['0','old']] }, status: 1 },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a, fixture.value);
    }
  } finally { await fs.destroy(); }
});

test('read -a rechecks array type before clearing or writing after a signal handler', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([]);
  const source = `trap 'unset a; declare -A a=([key]=kept)' USR1; read -ra a <<<'one two'`;
  try {
    for (const key of [null, '0']) {
      let execution = new DurableExecution(source, { fs, commands }); let signalled = false;
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (!signalled && event.kind === 'before-array-assignment' && event.key === key) { signalled = true; execution.deliverSignal('USR1'); }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true); assert.equal(execution.result.exitCode, 1);
      assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a, { kind: 'associative', elements: [['key','kept']] });
    }
  } finally { await fs.destroy(); }
});

test('array read checkpoints validate saved fields and retain cumulative work before the next write', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([]), source = "read -ra a <<<'one two'";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-assignment' && event.key === '1') break;
      assert.notEqual(event.kind, 'finished');
    }
    const saved = execution.snapshot(), state = JSON.parse(saved) as Snapshot;
    assert.deepEqual(state.variables.a, { kind: 'indexed', elements: [['0','one']] });
    assert.throws(() => DurableExecution.restore(source, JSON.stringify({ ...state, version: 62 }), { fs, commands }), /Invalid durable shell snapshot/);
    for (const patch of [{ index: 2 }, { values: ['one','changed'] }, { array: 'other' }, { reply: true }]) {
      const snapshot = JSON.parse(saved) as Snapshot, frame = snapshot.frames.findLast(frame => frame.kind === 'read');
      assert.ok(frame); Object.assign(frame, patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /Invalid durable shell snapshot/);
    }
    const restored = DurableExecution.restore(source, saved, { fs, commands, limits: { maxPatternSteps: state.patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/);
  } finally { await fs.destroy(); }
});
