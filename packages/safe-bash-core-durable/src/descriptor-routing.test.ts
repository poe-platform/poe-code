import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { symlinkFusePath, writeFuseFile, renameFusePath, FsError } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of [
  'emit >/dev/./stdout | copy </dev//stdin',
  'emit >/devices/stdout | copy </alias/0',
  'cd /alias; emit >1 | copy <0',
  'emit 3>&1 >/alias/3 | { read -N3 value </devices/stdin; record "$value"; }',
]) test('descriptor aliases retain one-byte streaming across restore: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await symlinkFusePath(fs, '/dev', '/devices'); await symlinkFusePath(fs, '/dev/fd', '/alias');
  const open = fs.open.bind(fs); let opens = 0, effects = 0;
  fs.open = async (...args) => { opens++; return open(...args); };
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('abc')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let step = 0; step < 300 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(effects, 1); assert.equal(opens, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(rows, source.includes('record') ? [['abc']] : []);
    assert.equal(new TextDecoder().decode(execution.result.stdout), source.includes('record') ? '' : 'abc');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { fs.open = open; await fs.destroy(); }
});

for (const path of ['/dev/./stdin', '/devices/stdin', '/alias/0']) test('source aliases execute streamed units once across restore: ' + path, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await symlinkFusePath(fs, '/dev', '/devices'); await symlinkFusePath(fs, '/dev/fd', '/alias');
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('record first\nrecord second\n')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'produce | source ' + path + '; record "$?"';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1); assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(rows, [['first'], ['second'], ['0']]); assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('normalized file aliases reopen retained inodes and source ordinary relative files', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/file', new TextEncoder().encode('abc'));
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record sourced\n'));
  await symlinkFusePath(fs, '/dev/fd', '/alias');
  const commands = new CommandRegistry([
    { name: 'replace', execute: async () => { await renameFusePath(fs, '/file', '/retained'); await writeFuseFile(fs, '/file', new TextEncoder().encode('new')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'exec 3</file; replace; read -N1 -u3 first; read -N1 reopened </alias/3; read -N1 -u3 second; record "$first" "$reopened" "$second"; exec 3<&-; PATH=/missing:/ source script';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let step = 0; step < 250 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(rows, [['a', 'a', 'b'], ['sourced']]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});


for (const source of [': >/alias/1; effect', 'source /alias/0; effect']) test('descriptor path cleanup is fatal before dispatch: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(); await symlinkFusePath(fs, '/dev/fd', '/alias');
  const forget = fs.forget.bind(fs), reason = new FsError('EACCES'); let failed = false, effects = 0;
  fs.forget = async (...args) => { await forget(...args); if (!failed) { failed = true; throw reason; } };
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands, stdin: 'effect\n' });
  try {
    await assert.rejects(execution.run(), error => error === reason);
    assert.equal(execution.executionState, 'failed'); assert.equal(effects, 0); assert.throws(() => execution.snapshot(), /failed/i);
  } finally { fs.forget = forget; await fs.destroy(); }
});

test('raw descriptor aliases reach the scheduler without decoding path bytes', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await symlinkFusePath(fs, '/dev/fd', '/alias');
  const lookup = fs.lookup.bind(fs); let rawLookups = 0;
  fs.lookup = (parent, name, options) => {
    if (name.length === 1 && name[0] === 255) { rawLookups++; return lookup(parent, new TextEncoder().encode('alias'), options); }
    return lookup(parent, name, options);
  };
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 }; } },
    { name: 'produce', execute: async context => { await context.stdout.write(new TextEncoder().encode('record sourced\n')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `emit | { read -N1 value < $'/\\xff/0'; record "$value"; }; produce | source $'/\\xff/0'`;
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let step = 0; step < 400 && execution.executionState !== 'finished'; step++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(rows, [['A'], ['sourced']]); assert.equal(rawLookups, 2);
  } finally { fs.lookup = lookup; await fs.destroy(); }
});
