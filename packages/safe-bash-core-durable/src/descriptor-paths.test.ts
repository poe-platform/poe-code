import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, renameFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of [
  'emit >/dev/stdout | copy </dev/stdin',
  'emit 3>&1 >/dev/fd/3 | copy 4<&0 </dev/fd/4',
  'emit >/dev/stdout | { read -N3 value </dev/stdin; declare -p value; }',
]) test('shell descriptor paths retain bounded streaming: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode('abc')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { calls++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let steps = 0; steps < 250 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), source.includes('declare') ? 'declare -- value="abc"\n' : 'abc');
    assert.equal(calls, source.includes('declare') ? 1 : 2);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('shell descriptor paths reopen retained regular inodes with independent read positions', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode('abc'));
  const commands = new CommandRegistry();
  const source = '{ read -n1 -u3 first; read -n1 reopened </dev/fd/3; read -n1 -u3 second; } 3</input';
  try {
    let execution = new DurableExecution(source, { fs, commands }), replaced = false;
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (event.kind === 'before-redirection' && event.target === '/dev/fd/3') {
        assert.equal(replaced, false); replaced = true;
        await renameFusePath(fs, '/input', '/moved'); await writeFuseFile(fs, '/input', new TextEncoder().encode('new'));
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(replaced); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.variables.first, 'a'); assert.equal(state.variables.reopened, 'a'); assert.equal(state.variables.second, 'b');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input')), 'new');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'abc'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const [redirect, expected, status] of [
  ['>/dev/fd/3', 'x', 0], ['>>/dev/fd/3', 'abcx', 0], ['<>/dev/fd/3', 'xbc', 0],
  ['>/dev/fd/3', 'abc', 1], ['>|/dev/fd/3', 'x', 0],
] as const) test('shell regular descriptor output honors ' + redirect + ' status ' + status, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', new TextEncoder().encode('abc'));
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { calls++; await context.stdout.write(Uint8Array.of(120)); return { exitCode: 0 }; } }]);
  const source = '{ ' + (status === 1 || redirect.startsWith('>|') ? 'set -C; ' : '') + 'emit ' + (redirect.startsWith('<>') ? '1' : '') + redirect + '; } 3<>/file';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 120 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status); assert.equal(calls, status ? 0 : 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), expected); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const [source, stdout, stderr] of [
  ['emit >/dev/stderr', '', 'OE'],
  ['emit >&/dev/stderr', '', 'OE'],
  ['emit 3>&1 >&/dev/fd/3', 'OE', ''],
  ['read -N3 input </dev/stdin; declare -p input', 'declare -- input="abc"\n', ''],
] as const) test('shell descriptor aliases preserve input and output routing: ' + source, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    await context.stdout.write(Uint8Array.of(79)); await context.stderr.write(Uint8Array.of(69)); return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(source, { fs, commands, stdin: 'abc' });
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), stdout); assert.equal(new TextDecoder().decode(execution.result.stderr), stderr);
  } finally { await fs.destroy(); }
});

for (const target of ['/dev/fd/99', '/dev/fd/999999999999999999999999']) test('shell missing descriptor alias fails before command launch: ' + target, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution('effect >' + target, { fs, commands }); await execution.run();
    assert.equal(execution.result.exitCode, 1); assert.equal(calls, 0); assert.match(new TextDecoder().decode(execution.result.stderr), /No such file or directory/);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('named descriptor reopened through a path outlives the original scope and remains usable', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode('abc'));
  const commands = new CommandRegistry();
  const source = '{ : {saved}</dev/fd/3; } 3</input; read -N3 -u"$saved" value; exec {saved}<&-';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let steps = 0; steps < 150 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).variables.value, 'abc'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('failed descriptor truncation retires the acquired handle and preserves the original input', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode('abc'));
  const original = fs.setattr!, release = fs.release; let opened = 0, released = 0;
  const open = fs.open;
  fs.open = async (...args) => { const handle = await open(...args); opened++; return handle; };
  fs.release = async (...args) => { released++; return release(...args); };
  fs.setattr = async (...args) => { if (args[1].size === 0n) throw new Error('truncate rejected'); return original(...args); };
  const commands = new CommandRegistry();
  try {
    const execution = new DurableExecution('{ : >/dev/fd/3; read -N3 -u3 value; } 3</input', { fs, commands }); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.equal((JSON.parse(execution.snapshot()) as Snapshot).variables.value, 'abc');
    assert.match(new TextDecoder().decode(execution.result.stderr), /truncate rejected/);
    assert.equal(opened, 2); assert.equal(released, 2); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
