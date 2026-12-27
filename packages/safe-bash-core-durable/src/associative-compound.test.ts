import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('associative compound assignments pair expanded keys and values without field splitting across restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: 'declare -A a=(key one other two); record "${a[key]}" "${a[other]}"', expected: ['one', 'two'] },
    { source: 'declare -A a; a+=(last); record "${a[last]+set}" "${a[last]}"', expected: ['set', ''] },
    { source: "declare -A a; v='space key'; a=($v value); record \"${a[space key]}\"", expected: ['value'] },
    { source: 'declare -A a; set -- key one other two; a=("$@"); record "${a[key one other two]+set}" "${a[key one other two]}"', expected: ['set', ''] },
    { source: 'declare -A a=(one [key]=value); record "${a[one]}"', expected: ['[key]=value'] },
    { source: 'declare -A a=(key first); a+=(key second); record "${a[key]}"', expected: ['second'] },
    { source: 'declare -A a=(key old); a+=(key new other "${a[key]}"); record "${a[key]}" "${a[other]}"', expected: ['new', 'new'] },
    { source: 'declare -A a=(key old); a+=([key]=new [other]="${a[key]}"); record "${a[key]}" "${a[other]}"', expected: ['new', 'new'] },
    { source: 'declare -A a=(key old); declare -A a+=(key new other "${a[key]}"); record "${a[key]}" "${a[other]}"', expected: ['new', 'old'] },
    { source: 'declare -A a=([key]=outer); f() { local a=(key inner); record "${a[@]}"; }; f; record "${a[key]}"', expected: ['key', 'inner'], extra: ['outer'] },
    { source: 'declare -A a=([key]=outer); f() { local a+=(child); record "${a[@]}"; }; f; record "${a[key]}"', expected: ['child'], extra: ['outer'] },
    { source: 'declare -A a=([key]=outer); f() { local -A a+=(key child); record "${a[key]}"; }; f; record "${a[key]}"', expected: ['child'], extra: ['outer'] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows.splice(0), fixture.extra ? [fixture.expected, fixture.extra] : [fixture.expected], fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('associative append retains earlier writes when a later expansion fails and EXIT runs after restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'declare -A a=(key old); set -u; trap \'record "$?" "${a[key]}"\' EXIT; a+=(key new other "$missing")';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 127);
    assert.deepEqual(rows, [['127', 'new']]);
  } finally { await fs.destroy(); }
});

test('associative assignment checkpoints retain byte keys, substitutions and the selected value through signals', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0, signalled = false;
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('saved')); return { exitCode: 0 }; } }]);
  const source = "trap 'value=changed' USR1; value=original; declare -A a=($'\\377' $(effect) key $value); declare -p a";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-assignment' && event.key === 'key' && !signalled) { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1); assert.equal(signalled, true);
    const output = new TextDecoder().decode(execution.result.stdout);
    assert.match(output, /\[\$'\\377'\]="saved"/); assert.match(output, /\[key\]="original"/);
  } finally { await fs.destroy(); }
});

test('associative assignment checkpoints reject forged pair cursors, expansion modes and selected keys', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -A a=(key one tail two)';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-assignment' && event.key === 'key') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const mutation of ['cursor', 'field', 'values', 'kind', 'key', 'warning', 'version']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'cursor') frame.index = 1;
      if (mutation === 'field') frame.field = 1;
      if (mutation === 'values') frame.values[0].push('extra');
      if (mutation === 'kind') frame.arrayKind = null;
      if (mutation === 'key') frame.key = 'forged';
      if (mutation === 'warning') frame.phase = 'warning';
      if (mutation === 'version') state.version = 66;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxPatternSteps: JSON.parse(snapshot).patternSteps } });
    await assert.rejects(restored.step(), /Pattern work limit/);
    const expanding = 'declare -A a=(key ${missing:-value})';
    const expansion = new DurableExecution(expanding, { fs, commands });
    let checked = false;
    for (let count = 0; count < 120; count++) {
      if ((await expansion.step()).kind !== 'parameter-enter') continue;
      const state = JSON.parse(expansion.snapshot());
      state.frames.findLast((frame: { kind: string }) => frame.kind === 'word').mode = 'fields';
      assert.throws(() => DurableExecution.restore(expanding, JSON.stringify(state), { fs, commands }), /snapshot/i);
      checked = true; break;
    }
    assert.equal(checked, true);
  } finally { await fs.destroy(); }
});

test('invalid associative compound entries diagnose and continue without discarding valid entries', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    "declare -A a=([a]=one ['']=bad [b]=two); record \"$?\" \"${a[a]}\" \"${a[b]}\"",
    "declare -A a=(a one '' bad b two); record \"$?\" \"${a[a]}\" \"${a[b]}\"",
    'declare -A a=([a]=one invalid [b]=two); record "$?" "${a[a]}" "${a[b]}"',
  ];
  try {
    for (const source of fixtures) {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows.splice(0), [['0', 'one', 'two']], source);
      assert.match(new TextDecoder().decode(execution.result.stderr), /bad array subscript|must use subscript/);
    }
  } finally { await fs.destroy(); }
});

test('associative entry warnings stream through bounded pipes without repeating diagnostics or skipping later writes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "set -e; { declare -A a=([a]=one bad ['']=bad [b]=two); declare -p a; } 2>&1 | { count=0; while IFS= read -r line; do ((++count)); done; declare -p count; }";
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 3 } });
  let warnings = 0;
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'before-array-error') warnings++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(warnings, 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- count="3"\n');
  } finally { await fs.destroy(); }
});
