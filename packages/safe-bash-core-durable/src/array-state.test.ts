import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import { writeFuseFile } from 'safe-bash-contracts';
import type { Snapshot } from './machine.js';

test('saved array variables preserve scalar element zero writes and child/local isolation through runtime boundaries', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record "$a"; (a=child; record "$a"); record "$a"; f() { local a=local; record "$a"; }; f; record "$a"; for a in loop; do :; done; record "$a"';
  const state = JSON.parse(new DurableExecution(source, { fs, commands }).snapshot()) as Snapshot;
  state.variables.a = { kind: 'indexed', elements: [['0', 'root'], ['7', 'seven']] };
  try {
    let execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands });
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['root'], ['child'], ['root'], ['local'], ['root'], ['loop']]);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a, { kind: 'indexed', elements: [['0', 'loop'], ['7', 'seven']] });
  } finally { await fs.destroy(); }
});

test('saved arrays reject malformed keys, duplicate byte identities and noncanonical element values before execution', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Invalid array snapshot executed'); } }]);
  const source = 'effect';
  const original = new DurableExecution(source, { fs, commands }).snapshot();
  try {
    for (const array of [
      { kind: 'indexed', elements: [['-1', 'bad']] },
      { kind: 'indexed', elements: [['01', 'bad']] },
      { kind: 'indexed', elements: [['9223372036854775808', 'bad']] },
      { kind: 'indexed', elements: [[['0'], 'bad']] },
      { kind: 'associative', elements: [['', 'bad']] },
      { kind: 'associative', elements: [[[255], 'one'], [[255], 'two']] },
      { kind: 'associative', elements: [['key', [65]]] },
      { kind: 'unknown', elements: [['key', 'value']] },
    ]) {
      const state = JSON.parse(original); state.variables.a = array;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const state = JSON.parse(original); state.variables.a = { kind: 'associative', elements: [['__proto__', 'own'], [[255], [254]]] };
    assert.doesNotThrow(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }));
  } finally { await fs.destroy(); }
});

test('arrays without element zero remain unset to scalar expansion, defaults and conditional presence tests', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record "${a-default}" "${a+present}"; [[ -v a ]]; record "$?"; set -u; trap \'record "$?"\' EXIT; record "$a"; record bad';
  const state = JSON.parse(new DurableExecution(source, { fs, commands }).snapshot()) as Snapshot;
  state.variables.a = { kind: 'indexed', elements: [['7', 'seven']] };
  try {
    let execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands });
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 127);
    assert.deepEqual(rows, [['default',''], ['1'], ['127']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'a: unbound variable\n');
  } finally { await fs.destroy(); }
});

test('arithmetic, export assignments and read update element zero while arrays stay out of host environments', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    assert.equal(Object.hasOwn(context.env, 'a'), false);
    rows.push([...context.args]); return { exitCode: 0 };
  } }]);
  const source = '((a+=2)); export a+=3; record "$a"; read a <<<line; record "$a"';
  const state = JSON.parse(new DurableExecution(source, { fs, commands }).snapshot()) as Snapshot;
  state.variables.a = { kind: 'indexed', elements: [['0', '1'], ['7', 'seven']] };
  try {
    let execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['33'], ['line']]);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).variables.a, { kind: 'indexed', elements: [['0', 'line'], ['7', 'seven']] });
  } finally { await fs.destroy(); }
});

test('source lookup and cd treat array-valued environment names without element zero as unset', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record sourced'));
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'source script; cd; record "$?"';
  const state = JSON.parse(new DurableExecution(source, { fs, commands }).snapshot()) as Snapshot;
  state.variables.PATH = { kind: 'indexed', elements: [['7', '/unused']] };
  state.variables.HOME = { kind: 'indexed', elements: [['7', '/unused']] };
  try {
    const execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands });
    await execution.run(); assert.deepEqual(rows, [['sourced'], ['1']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'cd: HOME not set\n');
  } finally { await fs.destroy(); }
});

test('indirection through an array without element zero follows the same missing-reference path as an unset scalar', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = ': "${!ref}"';
  const scalar = new DurableExecution(source, { fs, commands });
  try {
    await scalar.run();
    const state = JSON.parse(new DurableExecution(source, { fs, commands }).snapshot()) as Snapshot;
    state.variables.ref = { kind: 'indexed', elements: [['7', 'ignored']] };
    let execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands });
    for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'parameter-reference') assert.equal(event.target, null);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(execution.result, scalar.result);
  } finally { await fs.destroy(); }
});
