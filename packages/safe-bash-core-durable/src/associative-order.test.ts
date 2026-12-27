import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { getCommandArguments } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import { orderedElements, removeElement, writeElement, type Variables } from './variable.js';
import { valueBytes } from './value.js';

test('associative iteration preserves native bucket and collision order through overwrite, removal and restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures = [
    { source: 'declare -A a=([a]=one [b]=two [key]=three [0]=zero); record "${!a[@]}"', expected: ['0', 'b', 'a', 'key'] },
    { source: 'declare -A a=([k0]=first [k237]=second [k642]=third); record "${!a[@]}"', expected: ['k642', 'k237', 'k0'] },
    { source: "declare -A a=([k0]=first [k237]=second [k642]=third); a[k0]=changed; unset 'a[k237]'; a[k237]=again; record \"${!a[@]}\"", expected: ['k237', 'k642', 'k0'] },
    { source: 'a=old; declare -A a=([key]=one [other]=two [0]=zero [k0]=v [k237]=w); record "${!a[@]}"', expected: ['key', 'k237', 'k0', '0', 'other'] },
    { source: 'declare a; declare -A a; a[key]=one; a[other]=two; a[0]=zero; a[k0]=v; a[k237]=w; record "${!a[@]}"', expected: ['key', 'k237', 'k0', '0', 'other'] },
    { source: 'f() { local a; local -A a; a[key]=one; a[other]=two; a[0]=zero; a[k0]=v; a[k237]=w; record "${!a[@]}"; }; f', expected: ['0', 'k237', 'k0', 'key', 'other'] },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows.splice(0), [fixture.expected], fixture.source);
    }
  } finally { await fs.destroy(); }
});

test('associative byte keys use native byte hashing while retaining exact key identity', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = "declare -A a=([$'\\377']=byte [é]=unicode [z]=last [a]=first); record \"${!a[@]}\"";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[[122], [97], [255], [195, 169]]]);
  } finally { await fs.destroy(); }
});

test('associative growth preserves the native rehash order after JSON recovery', () => {
  let variables: Variables = {};
  const work = (): void => {};
  for (let index = 0; index < 2049; index++) {
    writeElement(variables, 'a', 'k' + index, String(index), 'associative', work);
    if (index !== 2047 && index !== 2048) continue;
    const hash = createHash('sha256');
    for (const [key] of orderedElements(variables.a, work)) { hash.update(valueBytes(key)); hash.update('\0'); }
    assert.equal(hash.digest('hex'), index === 2047
      ? 'a44d9cf537d401fa5ee789660d07a9e337476c396b1a0aa6733677859c671baa'
      : '99a861095fae09db280ff3edbc4ae018cd0bb645a032e8c6f9bc4d6d660b89c6');
    variables = JSON.parse(JSON.stringify(variables)) as Variables;
  }
  for (let index = 0; index < 2049; index++) removeElement(variables, 'a', 'k' + index, work);
  writeElement(variables, 'a', 'z0', 'first', 'associative', work);
  writeElement(variables, 'a', 'z10', 'second', 'associative', work);
  assert.deepEqual(orderedElements(variables.a, work).map(([key]) => key), ['z10', 'z0']);
});

test('compound replacement keeps grown associative capacity through checkpoint and local scope restoration', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const entries = Array.from({ length: 2049 }, (_, index) => '[k' + index + ']=' + index).join(' ');
  const source = 'declare -A a=(' + entries + '); a=([z0]=first [z10]=second); f() { local -A a=([z0]=local [z10]=inner); record "${!a[@]}"; }; f; record "${!a[@]}"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPatternSteps: 100_000_000 } });
  try {
    let completed = false;
    for (let count = 0; count < 2400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-command') completed = true;
      if (completed) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(completed, true);
    assert.deepEqual(rows, [['z0', 'z10'], ['z10', 'z0']]);
  } finally { await fs.destroy(); }
});

test('associative checkpoint validation rejects impossible capacities, out-of-order buckets and older formats', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'declare -A a=([a]=one [b]=two); :';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let snapshot = '';
    for (let count = 0; count < 100; count++) {
      if ((await execution.step()).kind === 'after-command') { snapshot = execution.snapshot(); break; }
    }
    assert.ok(snapshot);
    for (const buckets of [0, 127, 256, 513, 1024.5, 2147483648, '1024', null]) {
      const state = JSON.parse(snapshot); state.variables.a.buckets = buckets;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, String(buckets));
    }
    for (const mutation of ['order', 'count', 'indexed', 'version']) {
      const state = JSON.parse(snapshot);
      if (mutation === 'order') state.variables.a.elements.reverse();
      if (mutation === 'count') {
        state.variables.a.buckets = 128;
        state.variables.a.elements = Array.from({ length: 257 }, (_, index) => ['k' + index, 'value']);
      }
      if (mutation === 'indexed') state.variables.a = { kind: 'indexed', elements: [['0', 'value']], buckets: 128 };
      if (mutation === 'version') state.version = 67;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('a work-budget failure during associative growth preserves the previous array and its saved scope', () => {
  const variables: Variables = { a: { kind: 'associative', elements: [], buckets: 128 } };
  for (let index = 0; index < 256; index++) writeElement(variables, 'a', 'k' + index, String(index), 'associative', () => {});
  const saved = { ...variables }, before = JSON.stringify(variables), failure = new Error('work limit');
  let total = 0;
  writeElement({ ...variables }, 'a', 'next', 'value', 'associative', amount => { total += amount; });
  let remaining = Math.floor(total * 0.75);
  assert.throws(() => writeElement(variables, 'a', 'next', 'value', 'associative', amount => {
    remaining -= amount; if (remaining < 0) throw failure;
  }), error => error === failure);
  assert.equal(JSON.stringify(variables), before); assert.equal(JSON.stringify(saved), before);
});

test('local array conversion discards scalar contents and preserves temporary export and caller state', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const fixtures = [
    { source: 'f() { local a=old; local -A a; declare -p a; }; f', output: 'declare -A a=()\n' },
    { source: 'f() { local a=old; local -A a+=new; declare -p a; }; f', output: 'declare -A a=([0]="new" )\n' },
    { source: 'f() { local a=old; local -A a+=(key value); declare -p a; }; f', output: 'declare -A a=([key]="value" )\n' },
    { source: 'f() { local a=old; local -a a; declare -p a; }; f', output: 'declare -a a=()\n' },
    { source: 'f() { local a; local -A a; declare -p a; }; f', output: 'declare -A a\n' },
    { source: 'a=caller; f() { a=temp local -A a; declare -p a; }; f; declare -p a', output: 'declare -Ax a=()\ndeclare -- a="caller"\n' },
    { source: 'f() { local -A a=([key]=old); a=temp local -A a+=new; declare -p a; }; f', output: 'declare -Ax a=([0]="new" )\n' },
    { source: 'f() { local -a a=(old); local -A a=next; declare -p a; }; f', output: 'declare -a a=([0]="old")\n' },
    { source: 'g() { local -A a=([key]=inner); declare -p a; }; f() { local -a a=(outer); g; declare -p a; }; f', output: 'declare -A a=([key]="inner" )\ndeclare -a a=([0]="outer")\n' },
  ];
  try {
    for (const fixture of fixtures) {
      let execution = new DurableExecution(fixture.source, { fs, commands });
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output, fixture.source);
    }
  } finally { await fs.destroy(); }
});
