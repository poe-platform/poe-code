import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('declaration element operands expand before prefix bindings and before any element is assigned', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'a=outer; a=temp declare -a b[0]="$a"; declare -p a b', output: 'declare -- a="outer"\ndeclare -a b=([0]="outer")\n' },
    { source: 'a=(old); a=temp declare -a a[0]="$a"; declare -p a', output: 'declare -a a=([0]="old")\n' },
    { source: 'idx=0; idx=1 declare -a a[$idx]=value; declare -p a', output: 'declare -a a=([0]="value")\n' },
    { source: 'a=old; declare -a a[0]=new b[0]="$a"; declare -p a b', output: 'declare -a a=([0]="new")\ndeclare -a b=([0]="old")\n' },
    { source: 'a=old; declare -a a[0]=new b="$a"; declare -p a b', output: 'declare -a a=([0]="new")\ndeclare -a b=([0]="old")\n' },
    { source: 'a=old; a=temp declare -A a[key]=new b[key]="${a[key]}"; declare -p a b', output: 'declare -- a="old"\ndeclare -A b=([key]="old" )\n' },
    { source: 'f() { a=old; a=temp local -A a[key]=new; declare -p a; }; f', output: 'declare -ax a=([0]="new")\n' },
    { source: 'a=old; a=temp declare a=new; declare -p a', output: 'declare -- a="old"\n' },
    { source: 'a=old; a=temp declare -g a=new; declare -p a', output: 'declare -- a="new"\n' },
    { source: 'a=old; a=temp declare -ga a[2]=new; declare -p a', output: 'declare -a a=([0]="old" [2]="new")\n' },
    { source: 'a=old; a=temp declare -a a[2]=new; declare -p a', output: 'declare -a a=([0]="old" [2]="new")\n' },
    { source: 'a=old; a=temp declare -A a["space key"]=new; declare -p a', output: 'declare -- a="old"\n' },
    { source: 'i=0; i=5 declare -a a[i++]=new; declare -p i a', output: 'declare -- i="6"\ndeclare -a a=([5]="new")\n' },
    { source: 'declare() { value="$*"; }; declare -a a[0]=one; typeset -p value', output: 'declare -- value="-a a[0]=one"\n' },
    { source: "declare -A a[$'\\377']=$'\\376'; declare -p a", output: "declare -A a=([$'\\377']=$'\\376' )\n" },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('prepared declaration keys and values survive signals before dispatch without being expanded again', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'key=old; value=original; trap \'key=new; value=changed\' USR1; declare -A a[${key}]=${value}; declare -p a';
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-dispatch' && event.args[0] === 'declare') {
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -A a=([old]="original" )\n');
  } finally { await fs.destroy(); }
});

test('declaration operand snapshots reject invalid expansion phases and mismatched prepared arguments', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'key=old; declare -A a[${key:-fallback}]=${value-word}', execution = new DurableExecution(source, { fs, commands });
  try {
    let expanding = '', prepared = '';
    for (let count = 0; count < 100 && !prepared; count++) {
      const event = await execution.step(), snapshot = execution.snapshot(), state = JSON.parse(snapshot);
      if (!expanding && state.frames.some((frame: { kind: string }) => frame.kind === 'declaration-operand')) expanding = snapshot;
      if (event.kind === 'before-declaration') prepared = snapshot;
    }
    assert.ok(expanding); assert.ok(prepared);
    for (const patch of [{ key: 'injected' }, { value: 'injected' }, { phase: 'finish' }, { word: 0 }]) {
      const state = JSON.parse(expanding), operand = state.frames.find((frame: { kind: string }) => frame.kind === 'declaration-operand');
      Object.assign(operand, patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, JSON.stringify(patch));
    }
    for (const mutation of ['key', 'value', 'argument', 'version']) {
      const state = JSON.parse(prepared), frame = state.frames.at(-1);
      if (mutation === 'key' || mutation === 'value') frame.arrays[0][mutation] = 'injected';
      if (mutation === 'argument') frame.args[frame.index] = 'a[other]=word';
      if (mutation === 'version') state.version = 70;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('declaration element substitutions run key then value then command prefix exactly once across checkpoints', async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry(['key', 'value', 'prefix'].map(name => ({ name, execute: async context => {
    calls.push(name); await context.stdout.write(new TextEncoder().encode(name === 'key' ? '0' : name === 'value' ? 'one' : 'temp')); return { exitCode: 0 };
  } })));
  const source = 'x=$(prefix) declare -a a[$(key)]=$(value); declare -p a';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(calls, ['key', 'value', 'prefix']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a a=([0]="one")\n');
  } finally { await fs.destroy(); }
});

test('temporary prefixes cannot reinterpret an associative array as indexed storage', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -A a=([key]=old); a=temp declare -a a[2]=new; status=$?; declare -p status a';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- status="1"\ndeclare -A a=([key]="old" )\n');
    assert.match(new TextDecoder().decode(execution.result.stderr), /cannot convert array type/);
  } finally { await fs.destroy(); }
});
