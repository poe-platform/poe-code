import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, getCommandArguments, mkdirFusePath, symlinkFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const restore of [false, true]) test(`descriptor directory globs merge backing names across aliases (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/dev/fd', { recursive: true });
  await writeFuseFile(fs, '/dev/fd/backing', new Uint8Array());
  await writeFuseFile(fs, '/dev/fd/3', new Uint8Array());
  await writeFuseFile(fs, '/dev/fd/99', new Uint8Array());
  await symlinkFusePath(fs, '/dev/fd', '/alias');
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'exec 3<&0; record /dev/fd/*; record /alias/*; record /dev/../dev/fd/[0-9]*; exec 3<&-; record /dev/fd/*; record /dev/*/';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [
      ['0', '1', '2', '3', 'backing'].map(name => '/dev/fd/' + name),
      ['0', '1', '2', '3', 'backing'].map(name => '/alias/' + name),
      ['0', '1', '2', '3'].map(name => '/dev/../dev/fd/' + name),
      ['0', '1', '2', 'backing'].map(name => '/dev/fd/' + name),
      ['/dev/fd/'],
    ]);
  } finally { await fs.destroy(); }
});

test('descriptor globbing retains byte names and releases backing directory resources', async () => {
  const fs = createMemoryFuseFileSystem(), rows: number[][][] = [];
  await mkdirFusePath(fs, '/dev/fd', { recursive: true });
  const prefix = [...new TextEncoder().encode('/dev/fd/')];
  await writeFuseFile(fs, '/dev/fd/raw', new Uint8Array());
  const readdir = fs.readdir.bind(fs);
  fs.readdir = async (...args) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => new TextDecoder().decode(entry.name) === 'raw' ? { ...entry, name: Uint8Array.of(255) } : entry) };
  };
  let opened = 0, released = 0;
  const opendir = fs.opendir.bind(fs), releasedir = fs.releasedir.bind(fs);
  fs.opendir = async (...args) => { const handle = await opendir(...args); opened++; return handle; };
  fs.releasedir = async (...args) => { await releasedir(...args); released++; };
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push(context.args.map((_, index) => [...getCommandArguments(context).bytes(index)!])); return { exitCode: 0 };
  } }]);
  const source = 'record /dev/fd/*';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const closing = Object.values(JSON.parse(execution.snapshot()).directories as Record<string, { close?: string }>).filter(directory => directory.close === 'started').length;
      // A completed backend release remains borrowed until its receipt is accepted.
      assert.ok(opened - released <= execution.directories.size);
      assert.ok(execution.directories.size <= opened - released + closing);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[48, 49, 50, 255].map(byte => [...prefix, byte])]);
    assert.ok(opened > 0); assert.equal(opened, released);
    await writeFuseFile(fs, '/still-owned-by-host', new Uint8Array());
  } finally { await fs.destroy(); }
});

test('synthetic descriptor names consume the glob entry budget across restore', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'record /dev/fd/*; record /dev/fd/*';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxGlobEntries: 5 } });
    await assert.rejects(async () => {
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
    }, { code: 'EFBIG' });
    assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

test('descriptor globbing preserves backing directory denial', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/dev/fd', { recursive: true });
  fs.opendir = async () => { throw new FsError('EACCES'); };
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution('record /dev/fd/*', { fs, commands });
    await execution.run(); assert.deepEqual(rows, [['/dev/fd/*']]);
  } finally { await fs.destroy(); }
});

test('shell directories and relative globs use the descriptor namespace', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = 'cd /dev/fd; record *; cd ..; record */';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['/dev/fd', '0', '1', '2'], ['/dev', 'fd/']]);
  } finally { await fs.destroy(); }
});
