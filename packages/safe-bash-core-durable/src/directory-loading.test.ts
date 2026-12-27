import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, resolveFusePath, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type DirectoryReadRecovery } from './index.js';

test('pathname expansion acknowledges pause while a directory page is pending', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const readdir = fs.readdir.bind(fs), started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  let reads = 0;
  fs.readdir = async (...args) => { if (++reads === 1) { started.resolve(); await response.promise; } return readdir(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('record /dir/*', { fs, commands });
  const running = execution.run();
  try {
    await started.promise;
    let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged;
    if (!acknowledged) response.resolve();
    await pausing;
    const snapshot = execution.snapshot(); response.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot);
    execution.resume(); await running;
    assert.deepEqual(calls, [['/dir/a']]); assert.equal(reads, 1);
    assert.equal(pausedWhilePending, true);
  } finally { response.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const point of ['before-directory-read', 'directory-read-started', 'after-directory-read', 'before-directory-close'] as const) test(`directory receipts restore at ${point} without reopening the path`, async () => {
  const fs = createMemoryFuseFileSystem(), restoredFs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record /dir/*', execution = new DurableExecution(source, { fs, commands });
  let recoveries = 0, releases = 0, reads = 0;
  restoredFs.readdir = async () => { reads++; throw new Error('Unexpected reread'); };
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot), id = Object.keys(state.directories)[0]!;
    assert.ok(id); const request = state.directories[id].read;
    const resolved = await resolveFusePath(restoredFs, '/');
    const dh = await restoredFs.opendir(resolved.ino);
    const directories = new Map([[id, { fs: restoredFs, directory: { ino: resolved.ino, dh, release: async () => { releases++; await restoredFs.releasedir(resolved.ino, dh); await resolved.forget(); } } }]]);
    if (point === 'directory-read-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, directories }), /Missing directory read recovery/);
    const recovery: DirectoryReadRecovery = (context, operation) => {
      recoveries++; assert.equal(context.fs, restoredFs); assert.equal(operation.id, request.id); assert.equal(operation.offset, '0');
      return { entries: [{ name: new TextEncoder().encode('reconciled'), type: 'file', nextOffset: 1n }], eof: true };
    };
    let restored = DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, directories,
      ...(['before-directory-read', 'directory-read-started'].includes(point) ? { directoryReadRecoveries: new Map([[request.id, recovery]]) } : {}) });
    assert.equal(recoveries, 0);
    for (let count = 0; count < 100 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: restoredFs, commands, directories: restored.directories, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, invocations: restored.invocations, fileOpenings: restored.fileOpenings, directoryOpenings: restored.directoryOpenings });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(reads, 0); assert.equal(releases, 1);
    assert.equal(recoveries, ['before-directory-read', 'directory-read-started'].includes(point) ? 1 : 0);
    assert.deepEqual(calls, [[recoveries ? '/dir/reconciled' : '/dir/a']]); assert.equal(restored.directories.size, 0);
    for (const binding of execution.directories.values()) await binding.directory.release();
  } finally { await fs.destroy(); await restoredFs.destroy(); }
});

for (const unavailable of [false, true]) test(`directory pagination retains accepted pages and cookies across every boundary, unavailable=${unavailable}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  let reads = 0, releases = 0;
  const release = fs.releasedir.bind(fs); fs.releasedir = async (...args) => { releases++; await release(...args); };
  fs.readdir = async (_ino, _dh, offset, maximum) => {
    reads++; assert.equal(maximum, reads === 1 ? 128 : 256);
    if (offset === 0n) return { entries: [{ name: Uint8Array.of(97), type: 'file', nextOffset: 41n }], eof: false };
    assert.equal(offset, 41n);
    if (unavailable) throw new FsError('EACCES');
    return { entries: [{ name: Uint8Array.of(98), type: 'file', nextOffset: 73n }], eof: true };
  };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record /dir/*'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 2); assert.equal(releases, 1);
    assert.deepEqual(calls, [unavailable ? ['/dir/a'] : ['/dir/a', '/dir/b']]);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingBytes, 0); assert.equal(state.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('a directory read lets a sibling pipeline complete queued output', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>(), read = fs.readdir.bind(fs);
  fs.readdir = async (...args) => { started.resolve(); await response.promise; return read(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([
    { name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'supply', execute: async context => { await started.promise; await context.stdout.write(Uint8Array.of(120)); response.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'record /dir/* | supply'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['/dir/a']]); assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
  } finally { response.resolve(); await fs.destroy(); }
});

test('retained descriptor directory reads use the restored shell descriptor table', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const source = "trap 'exec 9>/created' USR1; record /dev/fd/*";
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      if (!delivered && event.kind === 'before-directory-read') { delivered = true; execution.deliverSignal('USR1', '0'); }
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(delivered, true);
    assert.deepEqual(rows, [['/dev/fd/0', '/dev/fd/1', '/dev/fd/2', '/dev/fd/9']]);
  } finally { await fs.destroy(); }
});

for (const cancel of ['abort', 'KILL'] as const) test(`directory reads cancel and release their retained handle on ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const controller = new AbortController(), reason = new Error('stop directory'), started = Promise.withResolvers<void>();
  const release = fs.releasedir.bind(fs); let releases = 0, cancelled = 0;
  fs.releasedir = async (...args) => { releases++; await release(...args); };
  fs.readdir = async (_ino, _dh, _offset, _size, options) => new Promise((_resolve, reject) => {
    started.resolve(); options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const execution = new DurableExecution(': /dir/*', { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === 'directory-read-started') break;
    await started.promise;
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else { execution.deliverSignal('KILL', '0'); await execution.run(); assert.equal(execution.result.exitCode, 137); }
    assert.equal(cancelled, 1); assert.equal(releases, 1); assert.equal(execution.directories.size, 0);
  } finally { await fs.destroy(); }
});

for (const child of ['(record child) &', 'record child | :', 'source <(record child)', 'coproc { record child; }; wait']) test(`signals during directory enumeration do not copy ownership into ${child}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap '${child}' USR1; record /dir/*; wait`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'directory-read-started') { execution.deliverSignal('USR1', '0'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(calls.toSorted(), [['/dir/a'], ['child']]); assert.equal(execution.directories.size, 0);
  } finally { await fs.destroy(); }
});

test('directory read ownership rejects stale and duplicated receipts before transfer', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const source = ': /dir/*', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === 'before-directory-read') break;
    const prepared = execution.snapshot(); assert.equal((await execution.step()).kind, 'directory-read-started');
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot), id = Object.keys(state.directories)[0]!, request = state.directories[id].read;
    assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Incompatible directory read/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, directoryReadRecoveries: new Map([[request.id, () => ({ entries: [], eof: true })]]) }), /Incompatible directory read recovery/);
    assert.equal(execution.snapshot(), snapshot);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.throws(() => execution.snapshot(), /transferred/); await assert.rejects(execution.step(), /transferred/);
    await restored.run(); assert.equal(restored.directories.size, 0);
  } finally { await fs.destroy(); }
});

test('directory snapshots validate cookies, receipts, ownership and non-resettable quotas', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const commands = new CommandRegistry(), source = ': /dir/*', execution = new DurableExecution(source, { fs, commands, limits: { maxGlobBytes: 32, maxPendingBytes: 64, maxPendingOperations: 1 } });
  let reads = 0; const read = fs.readdir.bind(fs); fs.readdir = (...args) => { reads++; return read(...args); };
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === 'before-directory-read') break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot), id = Object.keys(state.directories)[0]!;
    assert.equal(state.pendingBytes, state.directories[id].read.bytes); assert.equal(state.pendingOperations, 1); assert.equal(reads, 0);
    for (const [key, value] of [['offset', '-1'], ['offset', '01'], ['anchor', '18446744073709551616'], ['power', '0'], ['power', '3'], ['distance', '1'], ['pageSize', 129], ['pageSize', '128'], ['phase', 'bad']] as const) {
      const bad = JSON.parse(snapshot); bad.directories[id][key] = value;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    }
    for (const [key, value] of [['offset', '1'], ['maximum', 129], ['bytes', 34], ['phase', 'bad'], ['id', ''], ['page', {}]] as const) {
      const bad = JSON.parse(snapshot); bad.directories[id].read[key] = value;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    }
    const bad = JSON.parse(snapshot); bad.pendingBytes = 0;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingBytes: 1 } }), /Invalid/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingBytes: 999 } });
    await restored.run(); const final = JSON.parse(restored.snapshot());
    assert.equal(final.limits.maxPendingBytes, 64); assert.equal(final.pendingBytes, 0); assert.equal(final.pendingOperations, 0); assert.equal(reads, 1);
  } finally { await fs.destroy(); }
});

test('completed page receipts own their bytes and reject malformed saved entries', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const name = Uint8Array.of(97), calls: string[][] = [];
  fs.readdir = async () => ({ entries: [{ name, type: 'file', nextOffset: 1n }], eof: true });
  const source = 'record /dir/*', commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === 'after-directory-read') break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot), id = Object.keys(state.directories)[0]!;
    name[0] = 98; assert.equal(execution.snapshot(), snapshot);
    for (const [key, value] of [['name', []], ['name', [46]], ['name', [46, 46]], ['name', [0]], ['name', [47]], ['name', [256]], ['nextOffset', '0'], ['nextOffset', '01'], ['extra', true]] as const) {
      const bad = JSON.parse(snapshot); bad.directories[id].read.page.entries[0][key] = value;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run(); assert.deepEqual(calls, [['/dir/a']]);
  } finally { await fs.destroy(); }
});

test('directory pagination cycle detection survives restoration between pages', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  let reads = 0, releases = 0; const release = fs.releasedir.bind(fs);
  fs.releasedir = async (...args) => { releases++; await release(...args); };
  fs.readdir = async (_ino, _dh, offset) => { reads++; return { entries: [{ name: Uint8Array.of(97), type: 'file', nextOffset: offset === 1n ? 2n : 1n }], eof: false }; };
  const source = ': /dir/*', commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 80; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
      }
    }, reason => reason instanceof FsError && reason.code === 'EIO');
    assert.equal(reads, 3); assert.equal(releases, 1); assert.equal(execution.directories.size, 0);
  } finally { await fs.destroy(); }
});

for (const limits of [{ maxPendingBytes: 0 }, { maxPendingOperations: 0 }, { maxGlobBytes: 6 }]) test(`directory reservations and accepted names obey ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/long-name', new Uint8Array());
  let reads = 0, releases = 0; const release = fs.releasedir.bind(fs), read = fs.readdir.bind(fs);
  fs.releasedir = async (...args) => { releases++; await release(...args); };
  fs.readdir = (...args) => { reads++; return read(...args); };
  const execution = new DurableExecution(': /dir/*', { fs, commands: new CommandRegistry(), limits });
  try {
    await assert.rejects(execution.run(), reason => limits.maxGlobBytes ? reason instanceof FsError && reason.code === 'EFBIG' : reason instanceof Error && reason.message.includes('Pending command IO limit'));
    assert.equal(reads, limits.maxGlobBytes ? 1 : 0); assert.equal(releases, limits.maxGlobBytes ? 1 : 0); assert.equal(execution.directories.size, 0);
  } finally { await fs.destroy(); }
});

test('directory read and cleanup failures preserve the original failure', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const failure = new FsError('EIO'), cleanup = new Error('close failed'), release = fs.releasedir.bind(fs);
  fs.readdir = async () => { throw failure; };
  fs.releasedir = async (...args) => { await release(...args); throw cleanup; };
  const execution = new DurableExecution(': /dir/*', { fs, commands: new CommandRegistry() });
  try { await assert.rejects(execution.run(), reason => reason === failure); assert.equal(execution.directories.size, 0); }
  finally { await fs.destroy(); }
});

test('snapshot restore cannot reset directory cycle detection after an accepted page', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  fs.readdir = async (_ino, _dh, offset) => ({ entries: [{ name: Uint8Array.of(97), type: 'file', nextOffset: offset + 1n }], eof: offset !== 0n });
  const source = ': /dir/*', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot());
      if (event.kind !== 'before-directory-read' || state.globEntries === 0) continue;
      const snapshot = execution.snapshot(), id = Object.keys(state.directories)[0]!;
      for (const [key, value] of [['power', '1'], ['anchor', '0'], ['anchor', '2'], ['distance', '1']] as const) {
        const bad = JSON.parse(snapshot); bad.directories[id][key] = value;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      }
      await execution.run(); return;
    }
    assert.fail('No retained pagination boundary');
  } finally { for (const binding of execution.directories.values()) await binding.directory.release(); await fs.destroy(); }
});
