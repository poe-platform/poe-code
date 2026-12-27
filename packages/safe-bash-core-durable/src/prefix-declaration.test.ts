import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('compound declarations accept command-prefix assignments and retain the correct binding across recovery', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'x=temp declare -A a=([key]=next); declare -p a', output: 'declare -A a=([key]="next" )\n' },
    { source: 'x=temp y=other typeset -a a=(one two); declare -p a', output: 'declare -a a=([0]="one" [1]="two")\n' },
    { source: 'f() { x=temp local -A a=([key]=next); declare -p a; }; f', output: 'declare -A a=([key]="next" )\n' },
    { source: 'a=old; a=temp declare -A a+=([key]=next); declare -p a', output: 'declare -A a=([key]="next" [0]="old" )\n' },
    { source: 'f() { a=temp local -A a=([key]=next); declare -p a; }; f', output: 'declare -Ax a=()\n' },
    { source: 'a=caller; f() { a=temp local -a a+=(next); declare -p a; }; f; declare -p a', output: 'declare -ax a=()\ndeclare -- a="caller"\n' },
    { source: 'f() { local -a a=(old); a=temp local a=(next); declare -p a; }; f', output: 'declare -x a="temp"\n' },
    { source: 'a=old; declare -a a=(new) b="$a"; declare -p a b', output: 'declare -a a=([0]="new")\ndeclare -a b=([0]="new")\n' },
    { source: 'a=old; f() { local a=(new) b="$a"; declare -p a b; }; f; declare -p a', output: 'declare -a a=([0]="new")\ndeclare -- b="new"\ndeclare -- a="old"\n' },
    { source: 'a=outer; a=temp declare -a b=("$a"); declare -p a b', output: 'declare -- a="outer"\ndeclare -a b=([0]="outer")\n' },
    { source: 'local -a a=(new); declare -p a', output: 'declare -a a=([0]="new")\n' },
    { source: 'f() { local -p a=(new); declare -p a; }; f', output: 'declare -a a=([0]="new")\ndeclare -a a=([0]="new")\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0, fixture.source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('local compound conversion errors expand operands once and preserve subsequent declarations after restore', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('next')); return { exitCode: 0 }; } }]);
  const fixtures = [
    { prefix: '', output: 'declare -- status="1"\ndeclare -a a=([0]="old")\ndeclare -- b="after"\n' },
    { prefix: 'x=temp ', output: 'declare -- status="1"\ndeclare -a a=([0]="old")\ndeclare -- b="after"\n' },
    { prefix: 'a=temp ', output: 'declare -- status="0"\ndeclare -Ax a=()\ndeclare -- b="after"\n' },
  ];
  try {
    for (const fixture of fixtures) {
      const source = 'f() { local -a a=(old); ' + fixture.prefix + 'local -A a=([key]=$(effect)); status=$?; local b=after; declare -p status a b; }; f';
      let execution = new DurableExecution(source, { fs, commands }); const before = effects;
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(effects - before, 1, source);
      assert.equal(execution.result.exitCode, 0, source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, source);
      assert.match(new TextDecoder().decode(execution.result.stderr), /cannot convert/);
    }
  } finally { await fs.destroy(); }
});

test('compound arguments finish before prefix substitutions and remain applied when a function shadows the builtin', async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: async context => {
    calls.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.args[0] ?? '')); return { exitCode: 0 };
  } }]);
  const source = 'declare() { record "$@"; }; a=$(record prefix) declare -A a=([key]=$(record compound)); record "${a[key]}"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(calls, [['compound'], ['prefix'], ['-A', 'a'], ['compound']]);
  } finally { await fs.destroy(); }
});

test('early declaration snapshots reject forged scope, selected kinds, cursors and prior formats before effects', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Forged snapshot executed'); } }]);
  const source = 'x=temp declare -A a=([key]=value); effect', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      if ((await execution.step()).kind === 'before-array-assignment') break;
    }
    const saved = execution.snapshot();
    for (const patch of [{ scope: 'local' }, { scope: 'global' }, { scope: 'invalid' }, { scope: null }, { arrayKind: 'indexed' }, { index: 1 }, { field: 1 }]) {
      const state = JSON.parse(saved); Object.assign(state.frames.at(-1), patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, JSON.stringify(patch));
    }
    const previous = JSON.parse(saved); previous.version = 68;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});

test('global compound conversion failure retains completed operands and exits before prefix effects', async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: async context => {
    calls.push([...context.args]); await context.stdout.write(new TextEncoder().encode('next')); return { exitCode: 0 };
  } }]);
  const source = 'declare -a a=(old); trap \'declare -p a\' EXIT; a=$(record prefix) declare -A a=([key]=$(record compound)); record after';
  let execution = new DurableExecution(source, { fs, commands }); let diagnostic = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-error') {
        diagnostic = true;
        assert.equal(execution.result.stderr.length, 0);
        assert.deepEqual(calls, [['compound']]);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(diagnostic, true);
    assert.deepEqual(calls, [['compound']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a a=([0]="old")\n');
  } finally { await fs.destroy(); }
});

test('local compound append announces the binding change before applying it', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'a=caller; f() { local -A a+=(key value); declare -p a; }; f; declare -p a';
  let execution = new DurableExecution(source, { fs, commands }); let before = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-array-assignment' && event.key === null) {
        before = true; assert.equal(JSON.parse(execution.snapshot()).variables.a, 'caller');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(before, true);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -A a=([key]="value" )\ndeclare -- a="caller"\n');
  } finally { await fs.destroy(); }
});
