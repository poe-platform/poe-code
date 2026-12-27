import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const input of ['first\nsecond\n', new TextEncoder().encode('first\nsecond\n')]) test('stdin retains its cursor through every checkpoint: ' + typeof input, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'read first; record "$first" "$?"; read second; record "$second" "$?"; read end; record "$end" "$?"';
  let execution = new DurableExecution(source, { fs, commands, stdin: input });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, stdin: 'replacement\n', invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['first', '0'], ['second', '0'], ['', '1']]);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 13);
  } finally { await fs.destroy(); }
});

test('stdin copies binary input before commands run', async () => {
  const fs = createMemoryFuseFileSystem(), input = Uint8Array.of(0, 255, 128, 10);
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution('copy', { fs, commands, stdin: input }); input.fill(42);
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore('copy', execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1); assert.deepEqual(execution.result.stdout, Uint8Array.of(0, 255, 128, 10));
  } finally { await fs.destroy(); }
});

for (const monitor of [false, true]) test('background stdin follows launch job-control mode: ' + monitor, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = (monitor ? 'set -m; ' : '') + '{ read child; record child "$child" "$?"; } & wait; read parent; record parent "$parent" "$?"';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'value\n' });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, monitor ? [['child', 'value', '0'], ['parent', '', '1']] : [['child', '', '1'], ['parent', 'value', '0']]);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 6);
  } finally { await fs.destroy(); }
});

test('stdin feeds streaming pipelines while preserving delivered-byte accounting', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const source = 'set -m; copy | copy';
  let execution = new DurableExecution(source, { fs, commands, stdin: Uint8Array.of(255, 0), limits: { maxPipelineBytes: 1, maxInputBytes: 4 } });
  try {
    for (let count = 0; count < 450 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2); assert.deepEqual(execution.result.stdout, Uint8Array.of(255, 0));
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 4);
  } finally { await fs.destroy(); }
});

test('stdin byte ceilings survive restore and reject inconsistent saved cursors', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'read -N1 first; read -N2 second';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'abc', limits: { maxInputBytes: 2 } });
  try {
    for (let count = 0; count < 50; count++) if ((await execution.step()).kind === 'after-command') break;
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot) as import('./machine.js').Snapshot;
    assert.equal(saved.inputBytes, 1);
    for (const position of [-1, 2, 4]) {
      const invalid = structuredClone(saved); Object.assign(invalid.descriptions.input!, { position });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxInputBytes: 999 } });
    await assert.rejects(execution.run(), /Input byte limit/);
  } finally { await fs.destroy(); }
});

test('duplicated stdin descriptors share one saved cursor after the original closes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'exec 3<&0; read -u3 a; read b; exec 0<&-; read -u3 c; record "$a" "$b" "$c"';
  let execution = new DurableExecution(source, { fs, commands, stdin: 'a\nb\nc\n' });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['a', 'b', 'c']]);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 6);
  } finally { await fs.destroy(); }
});
