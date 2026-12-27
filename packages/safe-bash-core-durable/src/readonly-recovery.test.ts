import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const source of [
  "x=old; trap 'readonly x' USR1; x=new; reached=yes",
  "x=old; trap 'readonly x' USR1; x=new target; reached=yes",
]) test('protection added at dispatch is checked before applying pending values: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), seen: string[] = [];
  const commands = new CommandRegistry([{ name: 'target', execute: context => { seen.push(context.env.x!); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-dispatch' && event.offset === source.indexOf('x=new')) {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    const state = JSON.parse(execution.snapshot()), temporary = source.includes('target');
    assert.equal(state.variables.x, 'old'); assert.deepEqual(state.readonlyVariables, ["PPID","x"]);
    assert.equal(state.variables.reached, temporary ? 'yes' : undefined);
    assert.equal(execution.result.exitCode, temporary ? 0 : 1);
    assert.deepEqual(seen, temporary ? [undefined] : []);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'x: readonly variable\n');
  } finally { await fs.destroy(); }
});

test('signal protection rejects a pending arithmetic write without repeating its RHS', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "x=old; i=0; trap 'readonly x' USR1; ((x=i++)); status=$?";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-arithmetic-assignment' && event.name === 'x') {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.x, 'old'); assert.equal(state.variables.i, '1'); assert.equal(state.variables.status, '1');
  } finally { await fs.destroy(); }
});

test('a readonly failure retains prior assignments and fires EXIT cleanup once', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "count=0; readonly x=old; trap 'count=$((count+1)); observed=$y' EXIT; y=new x=bad; reached=yes";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.count, '1'); assert.equal(state.variables.observed, 'new'); assert.equal(state.variables.reached, undefined);
  } finally { await fs.destroy(); }
});

test('readonly local and hidden global flags restore through nested calls', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=outer; f(){ local -r x=inner; declare -gr x=global; g; inner=$x; }; g(){ local x=shadow; seen=$x; }; f; global=$x';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.seen, 'shadow'); assert.equal(state.variables.inner, 'inner'); assert.equal(state.variables.global, 'global');
    assert.deepEqual(state.readonlyVariables, ["PPID","x"]); assert.deepEqual(state.globalWrites, {});
  } finally { await fs.destroy(); }
});

test('readonly state stays isolated across child scopes without intermediate restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=old; (readonly x); value=$(readonly x); { readonly x; } | :; { readonly x; } & wait; x=new';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    assert.equal((await execution.run()).exitCode, 0);
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.x, 'new'); assert.deepEqual(state.readonlyVariables, ["PPID"]);
    assert.doesNotThrow(() => DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }));
  } finally { await fs.destroy(); }
});

test('readonly snapshots validate attribute lists, saved local flags and declaration options', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'x=outer; f(){ local -r x=inner; readonly y=value; }; f';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      if (event.kind === 'before-declaration' && event.name === 'readonly') break;
    }
    const snapshot = execution.snapshot();
    for (const change of ['duplicate', 'invalid-name', 'wrong-list', 'local-flag', 'set-flag', 'unset-flag', 'version']) {
      const state = JSON.parse(snapshot), declaration = state.frames.at(-1), call = state.frames.find((frame: { kind: string }) => frame.kind === 'call');
      if (change === 'duplicate') state.readonlyVariables = ['x', 'x'];
      if (change === 'invalid-name') state.readonlyVariables = ['not a name'];
      if (change === 'wrong-list') state.readonlyVariables = {};
      if (change === 'local-flag') call.locals.x.readonly = 'yes';
      if (change === 'set-flag') declaration.readonlySet = false;
      if (change === 'unset-flag') declaration.readonlyUnset = true;
      if (change === 'version') state.version--;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, change);
    }
  } finally { await fs.destroy(); }
});

for (const args of ['--help', '-p --help', '-a --help', '-n --help']) test('readonly help writes stdout and leaves bindings unchanged: ' + args, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'readonly ' + args;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
    assert.match(new TextDecoder().decode(execution.result.stdout), /^readonly: readonly /);
    assert.equal(execution.result.stderr.length, 0); assert.deepEqual(JSON.parse(execution.snapshot()).readonlyVariables, ["PPID"]);
  } finally { await fs.destroy(); }
});

for (const entry of [
  { command: 'a[0]=new', event: 'before-array-assignment', fatal: true },
  { command: 'a=(new)', event: 'before-array-assignment', fatal: true },
  { command: 'declare a=new', event: 'before-declaration', fatal: false },
  { command: 'declare -a a[0]=new', event: 'before-array-assignment', fatal: true },
  { command: 'a=i++', event: 'before-integer-write', fatal: true },
  { command: 'declare a=i++', event: 'before-integer-write', fatal: false },
]) test('signal protection guards a retained write: ' + entry.command, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const integer = entry.command.includes('i++');
  const prefix = integer ? 'declare -i a=7; i=0; ' : 'a=(old); ';
  const source = prefix + "trap 'readonly a' USR1; " + entry.command + '; rejected=$?; reached=yes';
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === entry.event && 'offset' in event && event.offset === source.indexOf(entry.command, prefix.length)) {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    const state = JSON.parse(execution.snapshot());
    assert.deepEqual(state.variables.a, integer ? '7' : { kind: 'indexed', elements: [['0', 'old']] });
    assert.equal(state.variables.reached, entry.fatal ? undefined : 'yes');
    assert.equal(execution.result.exitCode, entry.fatal ? 1 : 0);
    if (!entry.fatal) assert.equal(state.variables.rejected, '1');
    if (integer) assert.equal(state.variables.i, '1');
  } finally { await fs.destroy(); }
});

test('readonly array keys and scalar values preserve raw bytes through rejected writes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "key=$'\\xfe'; readonly x=$'\\xff'; declare -Ar a=([$'\\xfe']=$'\\xfd'); declare x=new; unset 'a[$key]'; saved=$x; element=${a[$key]}";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot());
    assert.deepEqual(state.variables.x, [255]); assert.deepEqual(state.variables.saved, [255]); assert.deepEqual(state.variables.element, [253]);
    assert.deepEqual(state.variables.a.elements, [[[254], [253]]]); assert.deepEqual(state.readonlyVariables, ["PPID","x","a"]);
  } finally { await fs.destroy(); }
});

for (const command of ['export x', 'declare -x x', 'export -n x', 'declare x', 'readonly x']) test('retained prefix publication cannot replace a newly protected binding: ' + command, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "x=old; trap 'readonly x' USR1; x=new " + command + '; rejected=$?; final=$x';
  const publishes = command === 'export x' || command === 'declare -x x';
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-declaration') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    const state = JSON.parse(execution.snapshot());
    assert.equal(state.variables.x, 'old'); assert.equal(state.variables.final, 'old');
    assert.equal(state.variables.rejected, publishes ? '1' : '0');
    assert.deepEqual(state.readonlyVariables, ["PPID","x"]);
    assert.equal(new TextDecoder().decode(execution.result.stderr).includes('readonly variable'), publishes || command === 'readonly x');
  } finally { await fs.destroy(); }
});
