import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('sparse indexed arrays preserve empty elements, append positions, negative indices and vector expansion through restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `a=(one '' three); a[7]=seven; a+=(last);
    record "$a" "\${a[1]}" "\${a[7]}" "\${a[-1]}" "\${#a[@]}";
    record "\${!a[@]}"; record "\${a[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['one','','seven','last','5'], ['0','1','2','7','8'], ['one','','three','seven','last']]);
  } finally { await fs.destroy(); }
});

test('indexed element updates and unset preserve sparse counts and empty quoted vectors', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `a=(one two); a[0]+=plus; unset 'a[1]'; a[9]=nine;
    record "\${a[@]}" "\${#a[@]}"; unset a; record "\${a[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['oneplus','nine','2'], []]);
  } finally { await fs.destroy(); }
});

test('local array declarations restore outer values and subshell array writes remain isolated across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `a=(root tail); f() { local -a a=(child); a[3]=local; record "\${a[@]}"; };
    f; record "\${a[@]}"; ( a[0]=sub; record "\${a[@]}" ); record "\${a[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['child','local'], ['root','tail'], ['sub','tail'], ['root','tail']]);
  } finally { await fs.destroy(); }
});

test('associative arrays preserve quoted keys, per-element updates and lazy defaults through restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `declare -A a=([key]=one ['space key']='two words'); a[key]+=plus;
    record "\${a[key]}" "\${a[space key]}" "\${#a[@]}";
    unset 'a[key]'; record "\${a[key]-missing}" "\${a[space key]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['oneplus','two words','2'], ['missing','two words']]);
  } finally { await fs.destroy(); }
});

test('array assignment expands values before selecting arithmetic indices without repeating completed mutations', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `a=(old); i=1; a[i++]=$((i+=10)); record "$i" "\${!a[@]}" "\${a[@]}";
    i=1; a=([i++]=$((i+=10)) $((i+=100))); record "$i" "\${!a[@]}" "\${a[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['12','0','11','old','11'], ['112','111','112','11','111']]);
  } finally { await fs.destroy(); }
});

test('associative keys and values retain raw bytes in saved state and command arguments', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = `declare -A a; a[$'\\xff']=$'\\xfe'; record "\${a[$'\\xff']}" "\${!a[@]}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[[254], [255]]]);
  } finally { await fs.destroy(); }
});

test('compound array prefixes expand once into temporary scalar command environments and preserve the outer array', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], environments: (string | undefined)[] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'effect', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('x')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); environments.push(context.env.a); return { exitCode: 0 }; } },
  ]);
  const source = 'i=0; a=(root tail); a=($(effect) $((i++))) record "$a"; record "$a" "$i"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 230 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.deepEqual(rows, [['root'], ['root','1']]); assert.deepEqual(environments, ['(x 0)', undefined]);
  } finally { await fs.destroy(); }
});

test('invalid indexed command prefixes skip both index and value mutations while the command still executes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'a=(root tail); i=0; a[i++]=$((i+=10)) record "$a"; record "$i" "$a"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); assert.notEqual(event.kind, 'before-arithmetic-assignment');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['root'], ['0','root']]);
    assert.match(new TextDecoder().decode(execution.result.stderr), /a\[i\+\+\].*not a valid identifier/);
  } finally { await fs.destroy(); }
});
