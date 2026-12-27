import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('read assigns indexed and associative destinations in order across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: "i=0; read -r 'a[i++]' 'a[i++]' <<<'one two three'; record \"$?\" \"$i\" \"${a[@]}\" \"${!a[@]}\"", expected: ['0','2','one','two three','0','1'] },
    { source: "a=(old); read -r 'a[@]' tail <<<'new next'; record \"$?\" \"${a[@]}\" \"$tail\"", expected: ['1','old',''] },
    { source: "a=(one two); read -r 'a[-1]' <<<'new'; record \"$?\" \"${a[@]}\"", expected: ['0','one','new'] },
    { source: "declare -A a=([key]=old); k=key; read -r 'a[$k]' <<<'new'; record \"$?\" \"${a[key]}\"", expected: ['0','new'] },
    { source: "i=0; read -r 'a[i++]' 'b[a[0]]' <<<'1 two'; record \"$?\" \"$i\" \"${a[@]}\" \"${b[@]}\" \"${!b[@]}\"", expected: ['0','1','1','two','1'] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows.pop(), fixture.expected, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('an invalid read destination preserves earlier writes and leaves later destinations untouched', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "i=0; third=untouched; read -r 'a[i++]' 'invalid[]' third <<<'one two three'; record \"$?\" \"$i\" \"${a[@]}\" \"$third\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['1','1','one','untouched']]);
  } finally { await fs.destroy(); }
});

test('read subscript evaluation uses temporary prefix variables without leaking their mutations', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: "i=7; i=0 read i 'a[i]' <<<'3 value'; record \"$i\" \"${a[@]}\" \"${!a[@]}\"", expected: ['7','value','3'] },
    { source: "i=7; i=0 read 'a[i++]' <<<'value'; record \"$i\" \"${a[@]}\" \"${!a[@]}\"", expected: ['7','value','0'] },
    { source: "a=old; i=0; a=temporary read 'a[i++]' <<<'value'; record \"$i\" \"${a[@]}\"", expected: ['1','old'] },
    { source: "a=(old); i=7; i=0 read 'a[$i]' <<<'value'; record \"$i\" \"${a[@]}\"", expected: ['7','value'] },
    { source: "unset i; i=3 read 'a[${i:=5}]' <<<'value'; record \"${i-unset}\" \"${a[@]}\" \"${!a[@]}\"", expected: ['unset','value','3'] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows.pop(), fixture.expected, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('read arithmetic subscript errors exit their shell scope after retaining earlier destinations', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    "trap 'record \"$?\" \"$first\"' EXIT; read first 'a[1/0]' <<<'one two'; record wrong",
    "set -u; trap 'record \"$?\" \"$first\"' EXIT; read first 'a[missing]' <<<'one two'; record wrong",
  ];
  try {
    for (const source of fixtures) {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
      assert.deepEqual(rows.splice(0), [['1','one']], source);
    }
  } finally { await fs.destroy(); }
});

test('read subscript substitutions receive temporary exports and are never replayed', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args, context.env.i ?? 'unset']); return { exitCode: 0 }; } },
    { name: 'key', execute: async context => { calls++; assert.equal(context.env.i, '3'); await context.stdout.write(new TextEncoder().encode('3')); return { exitCode: 0 }; } },
  ]);
  const source = "i=7; i=3 read 'a[$(key)]' <<<'value'; record \"$i\" \"${a[@]}\" \"${!a[@]}\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.deepEqual(rows, [['7','value','3','unset']]);
  } finally { await fs.destroy(); }
});

test('read retains the selected index when a signal changes variables before the write', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "trap 'i=7' USR1; i=0; read 'a[i++]' <<<'value'; record \"$i\" \"${a[@]}\" \"${!a[@]}\"";
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-array-assignment') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(rows, [['7','value','0']]);
  } finally { await fs.destroy(); }
});

test('read destination checkpoints validate fields, cursors and dynamic reference ownership', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "i=0; read first 'a[i++]' <<<'one two'";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-assignment') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const mutation of ['fields', 'cursor', 'name', 'reference', 'prefix', 'key', 'missing', 'version']) {
      const state = JSON.parse(snapshot), target = state.frames.at(-1), read = state.frames.at(-2);
      if (mutation === 'fields') read.values[1] = 'forged';
      if (mutation === 'cursor') read.index = 0;
      if (mutation === 'name') target.name = 'other';
      if (mutation === 'reference') target.reference = 999;
      if (mutation === 'prefix') target.prefix = false;
      if (mutation === 'key') target.key = 'not-an-index';
      if (mutation === 'missing') state.frames.pop();
      if (mutation === 'version') state.version = 64;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: JSON.parse(snapshot).patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/);
  } finally { await fs.destroy(); }
});
