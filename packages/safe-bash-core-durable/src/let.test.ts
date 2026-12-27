import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures: [string, string[][]][] = [
  ["x=old; x= let 'a[${x:=2}]=1' 'z=x'; record \"$?\" \"$x\" \"$z\" \"${a[2]}\"", [['0', '2', '2', '1']]],
  ['let; record "$?"; let --; record "$?"; let ""; record "$?"; let -1; record "$?"; let -- -1; record "$?"; let -x; record "$?"', [['1'], ['1'], ['1'], ['0'], ['0'], ['1']]],
  ['let "a=1" "a+=2" "a--"; record "$?" "$a"; let "a++" "a=0"; record "$?" "$a"', [['0', '2'], ['1', '0']]],
  ['let "a=1" "1/0" "b=2"; record "$?" "$a" "$b"; let "1; record injected"; record "$?"', [['1', '1', ''], ['1']]],
  ['x=1; x=10 let "x++" "y=x"; record "$?" "$x" "$y"; x=20 let "z=x"; record "$x" "$z"', [['0', '11', '11'], ['11', '20']]],
  ['let "a=9223372036854775807" "a++"; record "$?" "$a"; let "2#101+16#ff"; record "$?"', [['0', '-9223372036854775808'], ['0']]],
  ['let "x=1"; (let "x=2"; record "$x"); record "$x"; let "x=3" | :; record "$x"; f(){ local x=4; let "x++"; record "$x"; }; f; record "$x"', [['2'], ['1'], ['1'], ['5'], ['1']]],
  ['let "0 && (x=1)" "1 || (y=2)" "0 ? (z=3) : (a=4)"; record "$?" "$x" "$y" "$z" "$a"', [['0', '', '', '', '4']]],
];
for (const [source, expected] of fixtures) test('let retains arithmetic effects through every boundary: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, expected);
  } finally { await fs.destroy(); }
});

test('let array subscript effects run once and retain temporary-prefix arithmetic', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], environments: (string | undefined)[] = []; let calls = 0;
  const commands = new CommandRegistry([
    { name: 'index', execute: async context => { environments.push(context.env.x); calls++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=1; x=2 let \'a[$(index)]=x++\' \'b=a[2]+x\'; record "$x" "$b" "${a[2]}"; declare -A map; let \'map[key]+=4\'; record "${map[key]}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.deepEqual(environments, ['3']); assert.deepEqual(rows, [['3', '5', '2'], ['4']]);
  } finally { await fs.destroy(); }
});

for (const [source, status] of [
  ['set -e; trap \'record exit "$?"\' EXIT; let "x=1" "0"; record skipped', 1],
  ['set -u; trap \'record exit "$?"\' EXIT; let missing; record skipped', 127],
] as const) test('let failure unwinds once through EXIT cleanup: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status); assert.deepEqual(rows, [['exit', String(status)]]);
  } finally { await fs.destroy(); }
});

test('let help does not decrement a variable named help', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'help=7; let --help; record "$?" "$help"';
  try {
    const execution = new DurableExecution(source, { fs, commands }); await execution.run();
    assert.deepEqual(rows, [['2', '7']]); assert.match(new TextDecoder().decode(execution.result.stdout), /let.*arg/);
  } finally { await fs.destroy(); }
});

test('let snapshot validation rejects forged evaluation cursors and preserves cumulative arithmetic work', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'let "x=1" "x++"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxArithmeticSteps: 100 } });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-arithmetic-assignment') break;
    const saved = JSON.parse(execution.snapshot()) as Snapshot, index = saved.frames.findIndex(frame => frame.kind === 'let');
    assert.ok(index >= 0);
    for (const change of [{ index: -1 }, { index: 3 }, { args: [] }, { prefix: false }, { phase: 'next' }, { evaluation: {} }, { status: 2 }]) {
      const invalid = structuredClone(saved); Object.assign(invalid.frames[index]!, change);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxArithmeticSteps: saved.arithmeticSteps }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(execution.run(), /Arithmetic work limit/);
  } finally { await fs.destroy(); }
});

test('let resumes a selected assignment after a signal without reevaluating its right operand', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'x=2; trap "x=100" USR1; let "y=x+1" "z=x+1"; record "$y" "$z" "$x"';
  let execution = new DurableExecution(source, { fs, commands }); let sent = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && event.name === 'y' && !sent) { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['3', '101', '100']]);
  } finally { await fs.destroy(); }
});

test('let completes all argument expansions before evaluating expressions and skips later expressions after an error', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = []; let calls = 0;
  const commands = new CommandRegistry([
    { name: 'expression', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('x=9')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'x=1; let "1/0" "$(expression)"; record "$?" "$x"; ! let "0"; record "$?"; ! let "1"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.deepEqual(rows, [['1', '1'], ['0'], ['1']]);
  } finally { await fs.destroy(); }
});

for (const [source, status, expected] of [
  ['set -u; let \'a[missing]=2\'; record skipped', 127, []],
  ['set -u; declare -a a; let \'a[0]\'; record skipped', 127, []],
  ['set -u; (let missing); record "$?"', 0, [['1']]],
  ['set -u -o pipefail; let missing | :; record "$?"', 0, [['1']]],
  ['set -u; trap \'let missing\' EXIT; exit 7', 7, []],
] as const) test('let nounset errors retain their shell scope and EXIT status: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status); assert.deepEqual(rows, expected);
  } finally { await fs.destroy(); }
});
