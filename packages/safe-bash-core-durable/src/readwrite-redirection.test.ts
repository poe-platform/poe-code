import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, readFuseFile, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures = [
  {
    "source": ": <>file",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "abcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": ": <\\\n>file",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "abcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": "{ read -r -n 1 a; record \"$a\"; emit XY >&0; read -r -n 2 b; record \"$b\"; } <>file",
    "status": 0,
    "stdout": "<a><de>",
    "errors": false,
    "file": "aXYdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": "{ read -r -n 1 a <&3; emit XY >&3; read -r -n 2 b <&3; record \"$a\" \"$b\"; } 3<>file",
    "status": 0,
    "stdout": "<a><de>",
    "errors": false,
    "file": "aXYdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": "emit X 1<>file",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "Xbcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": "set -C; emit X 1<>file",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "Xbcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": ": <>fresh",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "abcdef",
    "fresh": "",
    "absent": false
  },
  {
    "source": ": <>directory; record \"$?\"",
    "status": 0,
    "stdout": "<1>",
    "errors": true,
    "file": "abcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": ": <>link",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "abcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": ": <>dangling",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "abcdef",
    "fresh": null,
    "absent": true
  },
  {
    "source": "emit X 1<>/dev/null",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "abcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": "f(){ emit X >&3; } 3<>file; f; f",
    "status": 0,
    "stdout": "",
    "errors": false,
    "file": "Xbcdef",
    "fresh": null,
    "absent": false
  },
  {
    "source": "{ read -r -n 1 a <&3; emit XY >&4; read -r -n 2 b <&3; record \"$a\" \"$b\"; } 3<>file 4>&3",
    "status": 0,
    "stdout": "<a><de>",
    "errors": false,
    "file": "aXYdef",
    "fresh": null,
    "absent": false
  }
];
for (const fixture of fixtures) test('read/write redirects restore native behavior: ' + fixture.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  await writeFuseFile(fs, '/file', new TextEncoder().encode('abcdef')); await mkdirFusePath(fs, '/directory');
  await symlinkFusePath(fs, 'file', '/link'); await symlinkFusePath(fs, 'absent', '/dangling');
  let output = '';
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(' '))); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { output += context.args.map(value => '<' + value + '>').join(''); return { exitCode: 0 }; } },
  ]);
  let execution: DurableExecution | undefined;
  try {
    execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(output, fixture.stdout); assert.equal(Boolean(execution.result.stderr.length), fixture.errors);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), fixture.file);
    if (fixture.fresh !== null) assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/fresh')), fixture.fresh);
    else await assert.rejects(statFusePath(fs, '/fresh'), { code: 'ENOENT' });
    if (fixture.absent) assert.equal((await readFuseFile(fs, '/absent')).length, 0);
    else await assert.rejects(statFusePath(fs, '/absent'), { code: 'ENOENT' });
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('read/write descriptors retain read-ahead, shared offsets and inode identity through restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/file', new TextEncoder().encode('abcdef'));
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode('XY')); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = '{ read -r -n 1 a; emit XY >&0; read -r -n 2 b; record "$a" "$b"; } <>file';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === source.indexOf('emit')) break;
    }
    const checkpoint = execution.snapshot(), state = JSON.parse(checkpoint) as Snapshot;
    const description = Object.values(state.descriptions).find(entry => entry.kind === 'file')!;
    assert.equal(description.kind, 'file');
    if (description.kind === 'file') { assert.equal(description.position, '1'); assert.equal(description.cursor, 1); assert.equal(description.bytes.length, 6); }
    await renameFusePath(fs, '/file', '/moved'); await writeFuseFile(fs, '/file', new TextEncoder().encode('replacement'));
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['a', 'de']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'aXYdef');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'replacement'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('read/write checkpoints reject corrupt read-ahead before taking file ownership', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/file', new TextEncoder().encode('abc'));
  const source = '{ read -r -n 1 a; :; } <>file';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === source.indexOf(':')) break;
    }
    const checkpoint = execution.snapshot();
    for (const change of [{ position: null }, { cursor: 3 }, { position: '0' }, { mode: 'write' }]) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const description = Object.values(state.descriptions).find(entry => entry.kind === 'file');
      assert.ok(description); Object.assign(description, change);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
    }
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await resumed.run()).exitCode, 0); assert.equal(resumed.files.size, 0);
  } finally { await fs.destroy(); }
});

test('read/write creation preserves the file installed by a competing creator', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const create = fs.create!.bind(fs); let raced = false;
  fs.create = async (parent, name, options) => {
    assert.equal(options.flag, 'a'); assert.equal(options.access, 'readwrite');
    if (!raced) {
      raced = true;
      const winner = await create(parent, name, options);
      try { await fs.write!(winner.ino, winner.fh, 0n, new TextEncoder().encode('winner')); }
      finally { await fs.release(winner.ino, winner.fh); await fs.forget(winner.ino, 1); }
    }
    return create(parent, name, options);
  };
  try {
    const source = ': <>fresh';
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(raced, true);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/fresh')), 'winner'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('read/write redirection requests both permissions before command dispatch', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', new Uint8Array([97]));
  const open = fs.open.bind(fs); let effects = 0, denied = false;
  fs.open = async (ino, options) => {
    if (options?.access === 'readwrite') { denied = true; throw new FsError('EACCES'); }
    return open(ino, options);
  };
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution('effect <>file', { fs, commands });
    assert.equal((await execution.run()).exitCode, 1); assert.equal(denied, true); assert.equal(effects, 0);
    assert.deepEqual([...await readFuseFile(fs, '/file')], [97]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('read/write offsets survive partial writes and bounded streaming pipeline recovery', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/file', new TextEncoder().encode('abcdef'));
  const write = fs.write!.bind(fs); let writes = 0, effects = 0;
  fs.write = async (ino, handle, position, bytes, options) => {
    writes++; return write(ino, handle, position, bytes.subarray(0, 1), options);
  };
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode(context.args.join(' '))); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { effects++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = '{ read -r -n 1 a; emit XY >&0; read -r -n 2 b; emit "$a:$b"; } <>file | copy';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'a:de'); assert.equal(effects, 3); assert.equal(writes, 2);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'aXYdef'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
