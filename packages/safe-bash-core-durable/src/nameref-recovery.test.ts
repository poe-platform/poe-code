import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution, type Boundary } from './index.js';

const interruptions: { source: string; select: (event: Boundary) => boolean; expected: Record<string, unknown> }[] = [
  { source: "x=1; y=10; declare -n r=x; trap 'declare -n r=y' USR1; ((r+=2))", select: event => event.kind === 'before-arithmetic-assignment' && event.name === 'x', expected: { x: '3', y: '10', r: 'y' } },
  { source: "x=1; y=10; declare -n r=x; trap 'declare -n r=y' USR1; r=3", select: event => event.kind === 'before-dispatch' && event.offset > 50, expected: { x: '3', y: '10', r: 'y' } },
  { source: "declare -i a=1; b=9; declare -n r=a; trap 'declare -n r=b' USR1; r=2+3", select: event => event.kind === 'before-integer-value' && event.expression === '2+3', expected: { a: '5', b: '9', r: 'b' } },
  { source: "declare -ia a=(1 2); b=9; i=0; declare -n r='a[i++]'; trap 'declare -n r=b; i=9' USR1; r=2+3", select: event => event.kind === 'before-integer-value' && event.expression === '2+3', expected: { a: { kind: 'indexed', elements: [['0', '5'], ['1', '2']] }, b: '9', i: '9', r: 'b' } },
  { source: "x=old; y=other; declare -n r=x; trap 'declare -n r=y' USR1; mapfile -t r <<< one", select: event => event.kind === 'before-array-assignment' && event.name === 'x', expected: { x: { kind: 'indexed', elements: [['0', 'one']] }, y: 'other', r: 'y' } },
];
for (const entry of interruptions) test('nameref selected destination survives a signal: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(entry.source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && entry.select(event)) { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot());
    for (const [name, value] of Object.entries(entry.expected)) assert.deepEqual(state.variables[name], value, name);
  } finally { await fs.destroy(); }
});

for (const mutation of ['nameref-type', 'nameref-local', 'foreign-binding', 'binding-owner', 'binding-target']) test('restore rejects malformed nameref state: ' + mutation, async () => {
  const source = "a=(one two); i=0; declare -n r='a[i++]'; value=$r";
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) { const event = await execution.step(); if (event.kind === 'parameter-reference' && event.name === 'r') break; }
    const state = JSON.parse(execution.snapshot()), parameter = state.frames.at(-1);
    assert.equal(parameter.kind, 'parameter');
    if (mutation === 'nameref-type') parameter.nameref = {};
    if (mutation === 'nameref-local') parameter.namerefLocal = { kind: 'unset' };
    if (mutation === 'foreign-binding') state.frames[0].binding = { name: 'x', target: 'x', key: null, reference: null, arrayKind: null, ready: true, unreadable: false };
    if (mutation === 'binding-owner') parameter.binding = { name: 'x', target: 'x', key: null, reference: null, arrayKind: null, ready: true, unreadable: false };
    if (mutation === 'binding-target') parameter.nameref = 'not a target';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});

test('nameref dynamic subscripts remain tied to their retained source', async () => {
  const source = "a=(one two); i=0; declare -n r='a[i++]'; r=new";
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) { const event = await execution.step(); if (event.kind === 'before-arithmetic-reference' && event.name === 'a') break; }
    const snapshot = execution.snapshot(); assert.equal(JSON.parse(snapshot).frames.at(-1).kind, 'binding-reference');
    for (const mutation of ['name', 'target', 'ready', 'key', 'child', 'local']) {
      const state = JSON.parse(snapshot), owner = state.frames.at(-2), child = state.frames.at(-1);
      if (mutation === 'name') owner.binding.name = 'b';
      if (mutation === 'target') owner.binding.target = 'b[i++]';
      if (mutation === 'ready') owner.binding.ready = true;
      if (mutation === 'key') owner.binding.key = '0';
      if (mutation === 'child') child.kind = 'indirect-reference';
      if (mutation === 'local') owner.binding.local = state.frames.length;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
  } finally { await fs.destroy(); }
});

test('nameref changes stay isolated in concurrent pipeline and background scopes', async () => {
  const source = 'x=outer; declare -n r=x; { declare -n r=y; r=pipeline; } | :; { declare -n r=z; r=background; } & wait; r=parent';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) { await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.x, 'parent'); assert.equal(state.variables.r, 'x');
    assert.equal(state.variables.y, undefined); assert.equal(state.variables.z, undefined); assert.deepEqual(state.namerefs, ['r']);
  } finally { await fs.destroy(); }
});

test('nameref array destinations retain raw byte keys and values', async () => {
  const source = "declare -A a; key=$'\\xff'; declare -n r='a[$key]'; r=$'\\xfe'; value=$r";
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) { await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot()); assert.deepEqual(state.variables.value, [254]); assert.deepEqual(state.variables.a.elements, [[[255], [254]]]);
  } finally { await fs.destroy(); }
});

test('nameref cycle traversal consumes the retained work budget across restores', async () => {
  const source = 'declare -n a=b b=c c=x; x=value; first=$a; second=$a';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) { const event = await execution.step(); if (event.kind === 'parameter-reference' && event.name === 'a') break; }
    const state = JSON.parse(execution.snapshot()); state.limits.maxPatternSteps = state.patternSteps;
    const restored = DurableExecution.restore(source, JSON.stringify(state), { fs, commands, limits: { maxPatternSteps: 1000000 } });
    assert.equal(JSON.parse(restored.snapshot()).limits.maxPatternSteps, state.patternSteps);
    await assert.rejects(restored.run(), /work limit|pattern.*limit/i);
  } finally { await fs.destroy(); }
});

test('an unresolved HOME reference keeps the existing portable tilde behavior without host-account lookup', async () => {
  const source = 'a=(/); declare -n HOME="a[0]"; resolved=~';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) { await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(JSON.parse(execution.snapshot()).variables.resolved, '~');
  } finally { await fs.destroy(); }
});

test('arithmetic snapshots cannot turn a nameref read into an assignment', async () => {
  const source = 'x=1; declare -n r=x; ((r+2))';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) { const event = await execution.step(); if (event.kind === 'before-arithmetic-reference' && event.name === 'r') break; }
    const state = JSON.parse(execution.snapshot()), arithmetic = state.frames.at(-1);
    assert.equal(arithmetic.kind, 'arithmetic'); arithmetic.evaluation.frames.pop();
    const pending = arithmetic.evaluation.frames.at(-1); pending.phase = 'write-select'; pending.written = '99'; pending.selected = { origin: 'r', name: 'x', key: null };
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});
