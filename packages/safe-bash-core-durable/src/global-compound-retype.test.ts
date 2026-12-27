import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('implicit global compound declarations retain quoted operands when rebuilding associative globals as indexed arrays', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'declare -A a=([k]=root); f() { local a=inner; declare -g a=(one two); declare -p a; }; f; declare -p a', output: 'declare -- a="inner"\ndeclare -a a=([0]="\'one\'" [1]="\'two\'")\n' },
    { source: 'declare -A a=([k]=root); f() { declare -g a=("space value" "a\'b"); }; f; declare -p a', output: 'declare -a a=([0]="\'space value\'" [1]="\'a\'\\\\\'\'b\'")\n' },
    { source: 'declare -A a=([k]=root); f() { declare -gx a=(); }; f; declare -p a', output: 'declare -ax a=()\n' },
    { source: 'declare -A a=([k]=root); f() { local -A a=([local]=inner); declare -gA a=(one two); declare -p a; }; f; declare -p a', output: 'declare -A a=([local]="inner" )\ndeclare -A a=([one]="two" )\n' },
    { source: 'declare -A a=([k]=root); declare -g a=(one two); declare -p a', output: 'declare -A a=([one]="two" )\n' },
    { source: 'declare -A a=([k]=root); f() { declare -g a=(one) b="$(declare -p a)"; }; f; declare -p a b', output: 'declare -a a=([0]="\'one\'")\ndeclare -- b="declare -a a=([0]=\\"\'one\'\\")"\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('implicit indexed reconstruction diagnoses quoted arithmetic keys before writing elements', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -A a=([k]=root); f() { declare -g a=([2]=new); }; f';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a, { kind: 'indexed', elements: [] });
    assert.match(new TextDecoder().decode(execution.result.stderr), /syntax error/);
  } finally { await fs.destroy(); }
});

test('implicit associative-to-indexed appends fail without reading native uninitialized array storage', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -A a=([k]=root); f() { local a=inner; declare -g a+=(one); }; f';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a, { kind: 'associative', elements: [['k', 'root']] });
    assert.match(new TextDecoder().decode(execution.result.stderr), /cannot convert array type/);
  } finally { await fs.destroy(); }
});

test('reconstruction retains byte operands and executes substitutions once across signal delivery and restore', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { calls++; await context.stdout.write(Uint8Array.of(255, 39)); return { exitCode: 0 }; } }]);
  const source = 'declare -A a=([key]=old); trap \'declare -gA a=([signal]=changed)\' USR1; f() { local a=inner; declare -g a=($(emit) ""); }; f';
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (!signalled && JSON.parse(execution.snapshot()).frames.at(-1)?.phase === 'retype') { execution.deliverSignal('USR1'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(signalled, true); assert.equal(calls, 1);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a, { kind: 'indexed', elements: [['0', [39, 255, 39, 92, 39, 39, 39]], ['1', "''"]] });
  } finally { await fs.destroy(); }
});

test('reconstruction checkpoints reject invalid declaration scope and incomplete operands', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -A a=([key]=old); f() { declare -g a=(one two); }; f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 150; count++) {
      await execution.step();
      if (JSON.parse(execution.snapshot()).frames.at(-1)?.phase === 'retype') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const mutation of ['scope', 'kind', 'cursor', 'values', 'keys', 'typed']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-1);
      if (mutation === 'scope') frame.scope = 'visible';
      if (mutation === 'kind') frame.arrayKind = 'indexed';
      if (mutation === 'cursor') frame.index = 1;
      if (mutation === 'values') frame.values.pop();
      if (mutation === 'keys') frame.keys.pop();
      if (mutation === 'typed') state.frames.at(-2).args[1] = '-gA';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});
