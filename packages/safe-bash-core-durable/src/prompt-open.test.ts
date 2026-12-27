import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, openFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileOpenRecovery } from './index.js';

for (const identity of ['hostname', 'passwd']) test(`prompt ${identity} acquisition pauses while opening its identity file`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/' + identity, new TextEncoder().encode(identity === 'hostname' ? 'node.example\n' : 'user:x:101:101::/:/bin/sh\n'));
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), open = fs.open.bind(fs); let opens = 0;
  fs.open = async (...args) => { opens++; started.resolve(); await finish.promise; return open(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = identity === 'hostname' ? "x='\\H'; record \"${x@P}\"" : "x='\\u'; record \"${x@P}\"";
  const execution = new DurableExecution(source, { fs, commands, predicateIdentity: { effectiveUid: 101 } }), running = execution.run();
  try {
    await started.promise; let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const heldPause = acknowledged; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.equal(opens, 1); assert.deepEqual(calls, [[identity === 'hostname' ? 'node.example' : 'user']]); assert.equal(heldPause, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const identity of ['hostname', 'passwd']) for (const point of ['before-file-open', 'file-open-started', 'after-file-open']) test(`prompt ${identity} acquisition reconciles ${point} without its original path`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  const bytes = new TextEncoder().encode(identity === 'hostname' ? 'node.example\n' : 'user:x:101:101::/:/bin/sh\n');
  await writeFuseFile(fs, '/etc/' + identity, bytes); await writeFuseFile(recoveredFs, '/retained', bytes);
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = identity === 'hostname' ? "x='\\H'; record \"${x@P}\"" : "x='\\u'; record \"${x@P}\"";
  const predicateIdentity = { effectiveUid: 101 }, execution = new DurableExecution(source, { fs, commands, predicateIdentity }); let recoveries = 0, releases = 0;
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).openings)[0]!; assert.ok(id);
    const file = await openFuseFile(recoveredFs, '/retained', { flag: 'r' }), release = file.release;
    file.release = async () => { releases++; await release(); };
    recoveredFs.open = async () => { throw new Error('Unexpected identity reopen'); };
    const files = new Map(point === 'after-file-open' ? [[id, { fs: recoveredFs, file }]] : []);
    const recovery: FileOpenRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, recoveredFs); assert.equal(request.path, '/etc/' + identity); assert.equal(request.mode, 'r'); assert.equal(request.id, id); return file;
    };
    if (point === 'file-open-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files, predicateIdentity }), /Missing file open recovery/);
    let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files, predicateIdentity,
      ...(point === 'after-file-open' ? {} : { fileOpenRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 160 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings, invocations: restored.invocations, predicateIdentity });
    }
    assert.equal(restored.executionState, 'finished'); assert.deepEqual(calls, [[identity === 'hostname' ? 'node.example' : 'user']]);
    assert.equal(recoveries, point === 'after-file-open' ? 0 : 1); assert.equal(releases, 1); assert.equal(restored.files.size, 0);
    assert.equal(restored.fileOpenings.size, 0); assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0);
  } finally {
    for (const binding of execution.fileOpenings.values()) { await binding.opening.finished; await binding.opening.result?.release(); }
    for (const binding of execution.files.values()) await binding.file.release();
    await fs.destroy(); await recoveredFs.destroy();
  }
});

test('unavailable prompt acquisition retains its fallback through every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc'); await writeFuseFile(fs, '/etc/hostname', new Uint8Array());
  let opens = 0; fs.open = async () => { opens++; throw new FsError('EACCES'); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "x='\\H'; record \"${x@P}\""; let execution = new DurableExecution(source, { fs, commands, env: { HOSTNAME: 'fallback' } });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['fallback']]); assert.equal(opens, 1);
    assert.equal(execution.fileOpenings.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const failure of [new FsError('EIO'), new Error('broken identity backend')]) test(`unexpected prompt acquisition failure remains fatal: ${failure.message}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc'); await writeFuseFile(fs, '/etc/hostname', new Uint8Array());
  fs.open = async () => { throw failure; }; let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution("x='\\H'; record \"${x@P}\"", { fs, commands });
  try {
    await assert.rejects(execution.run(), error => error === failure || error instanceof Error && error.cause === failure);
    assert.equal(calls, 0); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['before', 'started', 'abort']) test(`prompt acquisition cancels at ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc'); await writeFuseFile(fs, '/etc/hostname', new Uint8Array());
  const controller = new AbortController(), reason = new Error('stop prompt acquisition'); let opens = 0, cancelled = 0, calls = 0;
  fs.open = async (_ino, options) => new Promise((_resolve, reject) => {
    opens++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "x='\\H'; record \"${x@P}\""; let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === (cancel === 'before' ? 'before-file-open' : 'file-open-started')) break;
    if (cancel !== 'before') for (let count = 0; count < 100 && !opens; count++) await Promise.resolve();
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else {
      execution.deliverSignal('KILL', '0');
      for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
    }
    assert.equal(opens, cancel === 'before' ? 0 : 1); assert.equal(cancelled, opens); assert.equal(calls, 0); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('prompt acquisition validates the selected identity path and retained resource', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc'); await writeFuseFile(fs, '/etc/hostname', new Uint8Array());
  const source = "x='\\H'; : \"${x@P}\"", commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'after-file-open') break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).openings)[0]!;
    for (const mutate of [
      state => { state.openings[id].path = '/etc/passwd'; },
      state => { state.openings[id].mode = 'w'; },
      state => { state.openings[id].permissions = 0; },
      state => { state.retained = []; },
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'prompt').opening.id = 'forged'; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run(); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
