import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, openFuseFile } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileOpenRecovery } from './index.js';

const catalogue = Uint8Array.from(Buffer.from('3hIElQAAAAAGAAAAHAAAAEwAAAAAAAAAAAAAAAAAAAB8AAAACwAAAH0AAAAGAAAAiQAAAAYAAACQAAAABgAAAJcAAAAGAAAAngAAADgAAAClAAAACgAAAN4AAAASAAAA6QAAAAQAAAD8AAAAAwAAAAEBAAAKAAAABQEAAABIZWxsbyAkbmFtZQBlZmZlY3QAZXNjYXBlAHF1b3RlZABzaW1wbGUAQ29udGVudC1UeXBlOiB0ZXh0L3BsYWluOyBjaGFyc2V0PVVURi04Ckxhbmd1YWdlOiBlbl9VUwoASG9sYSAkbmFtZQAkKHByaW50ZiBleGVjdXRlZCkAYVxuYgBhImIAdHJhbnNsYXRlZAA=', 'base64'));
const env = { LC_ALL: 'en_US.utf8', LANGUAGE: 'en_US', TEXTDOMAIN: 'durable', TEXTDOMAINDIR: '/locale' };

for (const streamed of [false, true]) test(`catalogue acquisition acknowledges pause while an open is pending, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  const open = fs.open.bind(fs); let opens = 0;
  fs.open = async (...args) => { opens++; started.resolve(); await response.promise; return open(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(streamed ? 'source /dev/stdin' : 'record $"simple"', { fs, commands, env, stdin: new TextEncoder().encode('record $"simple"\n') });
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
    assert.deepEqual(calls, [['translated']]); assert.equal(opens, 1);
    assert.equal(pausedWhilePending, true);
  } finally { response.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const streamed of [false, true]) for (const point of ['before-file-open', 'file-open-started', 'after-file-open']) test(`catalogue acquisition reconciles ${point}, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue); await writeFuseFile(recoveredFs, '/retained', catalogue);
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = streamed ? 'source /dev/stdin' : 'record $"simple"';
  const execution = new DurableExecution(source, { fs, commands, env, stdin: 'record $"simple"\n' }); let recoveries = 0, releases = 0;
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).openings)[0]!; assert.ok(id);
    const file = await openFuseFile(recoveredFs, '/retained', { flag: 'r' }), release = file.release;
    file.release = async () => { releases++; await release(); };
    recoveredFs.open = async () => { throw new Error('Unexpected catalogue reopen'); };
    const files = new Map(point === 'after-file-open' ? [[id, { fs: recoveredFs, file }]] : []);
    const recovery: FileOpenRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, recoveredFs); assert.equal(request.path, '/locale/en_US/LC_MESSAGES/durable.mo'); assert.equal(request.mode, 'r'); assert.equal(request.id, id); return file;
    };
    if (point === 'file-open-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files }), /Missing file open recovery/);
    let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files,
      ...(point === 'after-file-open' ? {} : { fileOpenRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 160 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.deepEqual(calls, [['translated']]); assert.equal(releases, 1); assert.equal(recoveries, point === 'after-file-open' ? 0 : 1);
    assert.equal(restored.files.size, 0); assert.equal(restored.fileOpenings.size, 0); assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0);
  } finally {
    for (const binding of execution.fileOpenings.values()) { await binding.opening.finished; await binding.opening.result?.release(); }
    for (const binding of execution.files.values()) await binding.file.release();
    await fs.destroy(); await recoveredFs.destroy();
  }
});

for (const streamed of [false, true]) for (const point of ['before-file-open', 'file-open-started']) test(`KILL cancels catalogue acquisition at ${point}, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue); let opens = 0, cancelled = 0, calls = 0;
  fs.open = async (_ino, options) => new Promise((_resolve, reject) => {
    opens++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = streamed ? 'source /dev/stdin' : 'record $"simple"'; let execution = new DurableExecution(source, { fs, commands, env, stdin: 'record $"simple"\n' });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === point) break;
    if (point === 'file-open-started') for (let count = 0; count < 100 && !opens; count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(calls, 0);
    assert.equal(opens, point === 'before-file-open' ? 0 : 1); assert.equal(cancelled, opens); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
  } finally { await fs.destroy(); }
});

for (const streamed of [false, true]) test(`catalogue acquisition rejects forged selection and ownership, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const commands = new CommandRegistry(), source = streamed ? 'source /dev/stdin' : ': $"simple"';
  const execution = new DurableExecution(source, { fs, commands, env, stdin: ': $"simple"\n' });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'after-file-open') break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).openings)[0]!;
    for (const mutation of ['path', 'permissions', 'mode', 'selection', 'owner', 'retained']) {
      const state = JSON.parse(snapshot), frame = state.frames.find((frame: { opening?: unknown }) => frame.opening);
      if (mutation === 'path') state.openings[id].path = '/forged';
      else if (mutation === 'permissions') state.openings[id].permissions = 0;
      else if (mutation === 'mode') state.openings[id].mode = 'w';
      else if (mutation === 'owner') delete frame.opening;
      else if (mutation === 'retained') state.retained = [];
      else if (streamed) frame.stream.translationRequest.index++;
      else frame.translating++;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/, mutation);
      assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const failure of [new FsError('EIO'), new Error('broken catalogue backend')]) test(`unexpected catalogue acquisition failure remains fatal: ${failure.message}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  fs.open = async () => { throw failure; }; let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('record $"simple"', { fs, commands, env });
  try {
    await assert.rejects(execution.run(), error => error === failure || error instanceof Error && error.cause === failure);
    assert.equal(calls, 0); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const streamed of [false, true]) test(`unavailable catalogue acquisition retains fallback selection, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue); let opens = 0;
  fs.open = async () => { opens++; throw new FsError('EACCES'); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = streamed ? 'source /dev/stdin' : 'record $"simple"'; let execution = new DurableExecution(source, { fs, commands, env, stdin: 'record $"simple"\n' });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['simple']]); assert.equal(opens, 1);
    assert.equal(execution.fileOpenings.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const streamed of [false, true]) test(`cancelled catalogue acquisition releases a late handle, streamed=${streamed}`, async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/locale/en_US/LC_MESSAGES', { recursive: true });
  await writeFuseFile(fs, '/locale/en_US/LC_MESSAGES/durable.mo', catalogue);
  const open = fs.open.bind(fs), release = fs.release.bind(fs); let opens = 0, releases = 0, calls = 0;
  fs.open = async (ino, options) => { opens++; await finish.promise; const retained = { ...options }; delete retained.signal; return open(ino, retained); };
  fs.release = async (...args) => { releases++; return release(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = streamed ? 'source /dev/stdin' : 'record $"simple"'; let execution = new DurableExecution(source, { fs, commands, env, stdin: 'record $"simple"\n' });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'file-open-started') break;
    for (let count = 0; count < 100 && !opens; count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0'); let cancelled = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'file-open-cancelled') { cancelled = true; break; }
    assert.equal(cancelled, true);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.equal(opens, 1); assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
    assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

