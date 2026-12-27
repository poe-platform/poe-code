import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('array assignment frames preserve expansion order and sparse entries at every boundary', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'i=1; a=([i++]=$((i+=10)) $((i+=100))); a[0]=root; a+=(tail); record "$i" "$a"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['112', 'root']]);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a,
      { kind: 'indexed', elements: [['111','11'], ['112','111'], ['0','root'], ['113','tail']] });
  } finally { await fs.destroy(); }
});

test('staged array and scalar assignments preserve other elements and subsequent assignment visibility', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([]);
  const fixtures = [
    ['a=(one two); a=changed a[5]=five a+=more', [['0', 'changedmore'], ['1', 'two'], ['5', 'five']]],
    ['a=([2]=two [0]=zero); a[-1]+=PLUS', [['2', 'twoPLUS'], ['0', 'zero']]],
    ['a=(one two); a=() a+=(tail)', [['0', 'tail']]],
    ['a=(one two); a+=suffix a[4]=$a', [['0', 'onesuffix'], ['1', 'two'], ['4', 'onesuffix']]],
    ['a=(1 two) b=$((a++))', [['0', '2'], ['1', 'two']]],
    ['a=([7]=seven) b=${a:=root}', [['7', 'seven'], ['0', 'root']]],
  ] as const;
  try {
    for (const [source, elements] of fixtures) {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a, { kind: 'indexed', elements }, source);
    }
  } finally { await fs.destroy(); }
});

test('array words retain nested substitutions, lazy parameters and binary values without repeating effects', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => {
    effects++; await context.stdout.write(Uint8Array.of(255)); return { exitCode: 0 };
  } }]);
  const source = 'i=0; a=([i++]="${unset-$(effect)}" [$((i+=10))]=last); a[2]=$(effect)';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 2);
    const snapshot = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(snapshot.variables.i, '11');
    assert.deepEqual(snapshot.variables.a, { kind: 'indexed', elements: [['10', 'last'], ['2', [255]]] });
  } finally { await fs.destroy(); }
});

test('array subscript failures unwind durably without dispatching later commands', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    // Recorded Bash statuses distinguish nounset from arithmetic/subscript errors.
    for (const [source, status] of [['a[1/0]=bad; record', 1], ['set -u; a[missing]=bad; record', 127], ['a=(one); a[-3]=bad; record', 1]] as const) {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status, source);
    }
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

test('array parameter indices, lazy defaults and nested substitutions resume without repeating mutations', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'key', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('3')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'a=(zero one); i=0; record "${a[i++]}" "${a[i++]}" "$i" "${a[$(key)]:=three}" "${a[3]-$(key)}" "${a[@]}"; record "${a[1]#o}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 2);
    assert.deepEqual(rows, [['zero','one','2','three','three','zero','one','three'], ['ne']]);
  } finally { await fs.destroy(); }
});

test('array substring offsets select sparse indices while transforms retain separate elements', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'a=([1]=one [5]=five [9]=nine); record "${a[@]:2:2}"; record "${a[@]: -3}"; record "${a[@]:0}"; record "${a[@]^^}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['five','nine'], ['nine'], ['one','five','nine'], ['ONE','FIVE','NINE']]);
  } finally { await fs.destroy(); }
});

test('nounset array references fail while missing member lengths remain zero', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    for (const expression of ['${a[0]}', '${#a[0]}']) {
      const source = `set -u; a=([3]=three); record "${expression}"`;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, expression === '${#a[0]}' ? 0 : 127, expression);
    }
    assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

test('unset subscript evaluation saves mutations and substitutions and rejects injected command syntax', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'key', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('3')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `a=(zero one two three); i=1; unset 'a[i++]' 'a[$(key)]'; record "$i" "\${a[@]}";
    unset 'a[0]; key'; record "\${a[@]}"; unset 'a[@]'; record "\${a[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.deepEqual(rows, [['2','zero','two'], ['zero','two'], []]);
  } finally { await fs.destroy(); }
});

test('compound declarations expand in order and restore local values after nested calls', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'a=(outer tail); f() { local -a a=("$a" child) b=("${a[@]}"); record "${b[@]}"; }; f; record "${a[@]}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 230 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['outer','child'], ['outer','tail']]);
  } finally { await fs.destroy(); }
});

test('scalar variables retain scalar subscript, slicing and unset semantics through restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'a=scalar; record "${a[-1]}" "${a[@]:2:1}" "${a[@]: -3}"; unset "a[@]"; record "$a"; unset "a[0]"; record "${a-missing}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['','a','lar'], ['scalar'], ['missing']]);
  } finally { await fs.destroy(); }
});

test('incompatible compound declarations stop before replacing the existing array', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'a=(outer tail); declare -A a=([key]=one); record';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(calls, 0);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a, { kind: 'indexed', elements: [['0','outer'], ['1','tail']] });
  } finally { await fs.destroy(); }
});

test('array snapshot validation rejects forged cursors, references and declaration operands before effects', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const cases = [
    { source: 'a=([3]=three); record', event: 'before-array-assignment', kind: 'array-assignment',
      patches: [{ index: 99 }, { field: 99 }, { next: '-1' }, { values: [] }, { keys: [null, null] }] },
    { source: 'a=(zero); record "${a[0]}"', event: 'parameter-reference', kind: 'parameter',
      patches: [{ key: null }, { arrayMode: '@' }, { path: [-1] }, { reference: 0 }] },
    { source: 'a=(zero); unset "a[0]"; record', event: 'before-unset-element', kind: 'unset',
      patches: [{ key: null }, { reference: 0 }, { index: 99 }, { name: 'other' }] },
    { source: 'declare -a a[0]=zero; record', event: 'before-declaration', kind: 'declaration',
      patches: [{ arrays: [] }, { index: 99 }, { arrayKind: 'invalid' }, { pending: { injected: 'yes' } }] },
  ];
  try {
    for (const fixture of cases) {
      const execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        if (event.kind === fixture.event) break;
        assert.notEqual(event.kind, 'finished');
      }
      const saved = execution.snapshot();
      for (const patch of fixture.patches) {
        const snapshot = JSON.parse(saved) as Snapshot, frame = snapshot.frames.findLast(frame => frame.kind === fixture.kind);
        assert.ok(frame); Object.assign(frame, patch);
        assert.throws(() => DurableExecution.restore(fixture.source, JSON.stringify(snapshot), { fs, commands }), /Invalid durable shell snapshot/, JSON.stringify(patch));
      }
    }
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});
