import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const builtin of ['read', 'printf', 'unset']) test(`literal ${builtin} target survives an option-changing signal without invoking its subscript`, async () => {
  const operation = builtin === 'read' ? `read 'a[$(key)]' <<< value` : builtin === 'printf' ? `printf -v 'a[$(key)]' value` : `unset 'a[$(key)]'`;
  const source = `shopt -s assoc_expand_once; declare -A a=(['$(key)']=before [slot]=unchanged); trap 'shopt -u assoc_expand_once' USR1; ${operation}`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: () => { assert.fail('literal key ran a command'); } }]);
  let execution = new DurableExecution(source, { fs, commands }), signals = 0;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === (builtin === 'read' ? 'before-read-subscript' : builtin === 'printf' ? 'before-arithmetic-reference' : 'before-unset-element')) {
        execution.deliverSignal('USR1'); signals++;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0); assert.equal(signals, 1);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.assoc_expand_once, false);
    assert.deepEqual(new Map(state.variables.a.elements), new Map(builtin === 'unset' ? [['slot', 'unchanged']] : [['slot', 'unchanged'], ['$(key)', 'value']]));
  } finally { await fs.destroy(); }
});

test('literal reference sources preserve non-UTF-8 key bytes across every checkpoint', async () => {
  const source = Uint8Array.from([...new TextEncoder().encode("shopt -s assoc_expand_once; declare -A a; printf -v 'a["), 128, ...new TextEncoder().encode("]' value; printf '%s' \"${a[@]}\"")]);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'value');
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a.elements, [[[128], 'value']]);
  } finally { await fs.destroy(); }
});

test('snapshot validation rejects literal parsing modes on incompatible sources and owners', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('slot')); return { exitCode: 0 }; } }]);
  try {
    const source = `shopt -s assoc_expand_once; declare -A a; read 'a[$(key)]' <<< value`;
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200; count++) if ((await execution.step()).kind === 'before-read-subscript') break;
    for (const mutation of ['indexed', 'literal', 'reference']) {
      const snapshot = JSON.parse(execution.snapshot());
      const unit = snapshot.sources.findLast((entry: { literal?: boolean }) => entry.literal);
      assert.ok(unit);
      if (mutation === 'indexed') unit.indexed = true;
      else if (mutation === 'literal') unit.literal = 'invalid';
      else unit.reference = false;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
    }
    const conditional = `declare -A a=([slot]=yes); [[ -v 'a[$(key)]' ]]`;
    const checking = new DurableExecution(conditional, { fs, commands });
    for (let count = 0; count < 200; count++) if ((await checking.step()).kind === 'before-arithmetic-reference') break;
    const snapshot = JSON.parse(checking.snapshot());
    const pending = snapshot.frames.at(-1);
    assert.equal(pending.kind, 'binding-reference');
    snapshot.sources.find((entry: { script: number }) => entry.script === pending.reference).literal = true;
    assert.throws(() => DurableExecution.restore(conditional, JSON.stringify(snapshot), { fs, commands }), /snapshot/i);
    assert.equal(calls, 0);
  } finally { await fs.destroy(); }
});

for (const [expression, slot, literal, count] of [
  ['a[$(key)]++', '4', '8', 0],
  ['a[$(key)]+=indexed[0]+3', '10', '7', 1],
  ['a[$(key)]=indexed[0]+3', '3', '7', 1],
  ['a[$(key)]+=rhs', '10', '7', 1],
  ['a[$(key)]+=1||indexed[0]', '4', '8', 0],
  ['a[$(key)]+=0?indexed[0]:3', '4', '10', 0],
] as const) test(`arithmetic context resumes read and write selection independently: ${expression}`, async () => {
  const source = `shopt -s assoc_expand_once; declare -A a=([slot]=4 ['$(key)']=7); indexed=(0); rhs='indexed[0]+3'; let '${expression}'`;
  const fs = createMemoryFuseFileSystem(); let calls = 0, writes = 0;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('slot')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && event.name === 'a') {
        writes++;
        assert.equal(calls, count);
        assert.deepEqual(new Map(JSON.parse(execution.snapshot()).variables.a.elements), new Map([['slot', '4'], ['$(key)', '7']]));
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(new Map(JSON.parse(execution.snapshot()).variables.a.elements), new Map([['slot', slot], ['$(key)', literal]]));
    assert.equal(writes, 1); assert.equal(calls, count);
  } finally { await fs.destroy(); }
});

test('arithmetic lexical continuations reject changed token spans, modes and write ownership', async () => {
  const source = `shopt -s assoc_expand_once; declare -A a; let "a['unclosed]++"`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 200; step++) if ((await execution.step()).kind === 'before-arithmetic-reference') break;
    const original = execution.snapshot();
    for (const mutation of ['mode', 'start', 'end', 'subscript', 'minimum', 'write', 'context']) {
      const snapshot = JSON.parse(original), owner = snapshot.frames.findLast((frame: { kind: string }) => frame.kind === 'let');
      const token = owner.evaluation.frames.at(-1);
      assert.equal(token.role, 'token'); assert.equal(token.target.literal, true);
      if (mutation === 'mode') token.target.literal = false;
      else if (mutation === 'start') token.target.start++;
      else if (mutation === 'end') token.target.end--;
      else if (mutation === 'subscript') token.target.subscript = 'elsewhere';
      else if (mutation === 'minimum') token.minimum = 1;
      else if (mutation === 'write') { token.phase = 'write-select'; token.operator = '++'; token.written = '99'; }
      else snapshot.arithmeticExpanded = 'true';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /snapshot/i, mutation);
    }
    await execution.run();
    assert.equal(execution.result.exitCode, 1);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.a.elements, [["'unclosed", '1']]);
  } finally { await fs.destroy(); }
});
