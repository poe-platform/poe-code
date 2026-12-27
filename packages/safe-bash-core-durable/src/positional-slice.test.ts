import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('positional slices preserve argument boundaries, zeroth identity and negative offsets at every restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- 'a b' '' c d; record "\${@:1:2}"; record "\${@:0:2}"; record "\${@: -2}";
record "\${@: -5}"; record "\${@: -6}"; record "\${@:5}"; record "\${@:1:0}"; record "\${@:2:9223372036854775807}";
record "\${@:9223372036854775807}" "\${@: -9223372036854775808}";
IFS=:; record "\${*:0:3}" "pre\${@:2:2}post"; IFS=; record "\${*:1:3}";
set --; record "\${@:0}"; record "\${@:1}"; record "\${*:0}" "\${*:1}"; set -u; record "\${@:0:1}" "\${@:1:1}"`;
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands, argv0: 'runner' });
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, argv0: 'ignored', fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 0);
      assert.deepEqual(rows, [['a b', ''], ['runner', 'a b'], ['c', 'd'], ['runner', 'a b', '', 'c', 'd'], [], [], [], [''], [],
        ['runner:a b:', 'pre', 'cpost'], ['a bc'], ['runner'], [], ['runner', ''], ['runner']]);
    }
  } finally { await fs.destroy(); }
});

test('positional slice end overflow retains Bash signed 64-bit selection behavior', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- a b c; record "\${@:0:9223372036854775807}"; record "\${@:1:9223372036854775807}";
record "\${@:2:9223372036854775806}"; record "\${@:2:9223372036854775805}"; record "\${@:4:9223372036854775807}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, argv0: 'runner' });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['runner', 'a', 'b', 'c'], ['a'], ['b'], ['b', 'c'], []]);
  } finally { await fs.destroy(); }
});

test('zeroth shell argument supports scalar operators and stays unchanged through function and child scopes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -u; record "$0" "\${00}" "\${#0}" "\${0:1:2}" "\${0:-fallback}" "\${0^^}";
f() { local x=1; record "$0" "$1" "\${@:0:2}"; (record "$0"); }; f inner; eval 'record "$0"'; record "$0"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, argv0: 'a🙂éz' });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['a🙂éz', 'a🙂éz', '4', '🙂é', 'a🙂éz', 'A🙂ÉZ'], ['a🙂éz', 'inner', 'a🙂éz', 'inner'], ['a🙂éz'], ['a🙂éz'], ['a🙂éz']]);
    rows.length = 0;
    await new DurableExecution('record "$0"', { fs, commands }).run();
    assert.deepEqual(rows, [['safe-bash-core-durable']]);
    rows.length = 0;
    await new DurableExecution('record "${0-fallback}" "${0:-fallback}" "${@:0:1}"', { fs, commands, argv0: '' }).run();
    assert.deepEqual(rows, [['', 'fallback', '']]);
  } finally { await fs.destroy(); }
});

test('vector indices evaluate in order, skip unreachable lengths and preserve arithmetic work across restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[1])); return { exitCode: 0 }; } },
  ]);
  const source = `set -- a b c; i=1; record "\${@:i++:++i}" "$i"; record "\${@:$(emit offset 2):$(emit length 1)}";
record "\${@:5:$(emit skipped 1)}" "\${@: -5:$(emit skipped 1)}"; i=0; j=0; record "\${@:$((i+=4)):$((j+=1))}" "$i" "$j";
set --; i=0; j=0; record "\${@:$((i+=1)):$((j+=1))}" "$i" "$j"; record "\${@:0:1}"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, argv0: 'runner' });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['a', 'b', 'c', '3'], ['b'], [], ['4', '1'], ['1', '1'], ['runner']]);
    assert.deepEqual(effects, ['offset', 'length']);
  } finally { await fs.destroy(); }
});

test('vector slices retain the selected arguments while a signal changes positional parameters', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'set -- changed; i=9' USR1; set -- a b c; i=0; record "\${@:i++:2}" "$@" "$i"`;
  let signalled = false;
  try {
    let execution = new DurableExecution(source, { fs, commands, argv0: 'runner' });
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-assignment' && !signalled) { signalled = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(signalled, true);
    assert.deepEqual(rows, [['runner', 'a', 'changed', '1']]);
  } finally { await fs.destroy(); }
});

test('negative vector lengths fail at a restorable boundary and reject corrupt slice state', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -- a b c; trap 'record "$?"' EXIT; record "\${@:2:-1}"; record wrong`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'before-parameter-slice') { /* Stop before slicing. */ }
    const checkpoint = execution.snapshot();
    for (const mutate of [
      (state: { argv0?: unknown; frames: Record<string, unknown>[] }) => { state.argv0 = 2; },
      (state: { argv0?: unknown; frames: Record<string, unknown>[] }) => { delete state.argv0; },
      (state: { argv0?: unknown; frames: Record<string, unknown>[] }) => { state.frames.at(-1)!.start = 5; },
      (state: { argv0?: unknown; frames: Record<string, unknown>[] }) => { state.frames.at(-1)!.operands = []; },
      (state: { argv0?: unknown; frames: Record<string, unknown>[] }) => { state.frames.at(-1)!.phase = 'error'; state.frames.at(-1)!.value = '1'; },
    ]) {
      const invalid = JSON.parse(checkpoint); mutate(invalid);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    const state = JSON.parse(checkpoint);
    const limited = DurableExecution.restore(source, checkpoint, { fs, commands, limits: { maxArithmeticSteps: state.arithmeticSteps } });
    await assert.rejects(limited.run(), /arithmetic work limit/i);
    execution = DurableExecution.restore(source, checkpoint, { fs, commands });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.result.exitCode, 1);
    assert.match(new TextDecoder().decode(execution.result.stderr), /substring expression < 0/);
    assert.deepEqual(rows, [['1']]);
  } finally { await fs.destroy(); }
});

test('shell identity and positional slices survive scheduled pipelines, substitutions and sourced arguments', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
  ]);
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record "$0" "${@:0:2}"'));
  const source = `set -- original; record "$0" "\${@:0:2}" | :; record "$(emit "$0")" "$1"; source /script included; record "$1" "$\\
0"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, argv0: 'runner' });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['runner', 'runner', 'original'], ['runner', 'original'], ['runner', 'runner', 'included'], ['original', 'runner']]);
  } finally { await fs.destroy(); }
});
