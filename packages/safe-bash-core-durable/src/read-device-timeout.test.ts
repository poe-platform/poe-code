import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, createMemoryFuseFileSystem, statFusePath, type FuseDescriptorSource } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import { FsError } from 'safe-bash-contracts';

test('character devices keep their read deadline across a pause and restoration', async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry();
  const source = 'read -t1 x </dev/zero';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxInputBytes: 8 } });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'before-read') now += 2000;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 142);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 0);
  } finally { await fs.destroy(); }
});

test('a blocked device read aborts at its saved deadline and leaves later input available', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  let reads = 0, cancelled = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      read: async (_offset, _size, options) => {
        if (++reads > 1) return new TextEncoder().encode('later\n');
        return new Promise<Uint8Array>((_resolve, reject) => {
          options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
        });
      },
      release: async () => {},
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = '{ read -t1 -u3 x; record "$?" "$x"; read -u3 y; record "$?" "$y"; } 3</dev/fd/7';
  let execution = new DurableExecution(source, { fs, commands, signal: t.signal });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read') break;
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, signal: t.signal });
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'file-read-started') break;
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(reads, 1); t.mock.timers.tick(1001);
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read-assignment') break;
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, signal: t.signal });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 2); assert.equal(cancelled, 1);
    assert.deepEqual(rows, [['142', ''], ['0', 'later']]); assert.equal(JSON.parse(execution.snapshot()).inputBytes, 6);
  } finally { await fs.destroy(); }
});

test('bytes returned after timeout stay in shared read-ahead while earlier partial input is assigned', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  let reads = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      read: async (_offset, _size, options) => {
        if (++reads === 1) return new TextEncoder().encode('one ');
        return new Promise<Uint8Array>(resolve => {
          options!.signal!.addEventListener('abort', () => { resolve(new TextEncoder().encode('tail\n')); }, { once: true });
        });
      }, release: async () => {},
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = '{ read -t1 -u3 x; record "$?" "$x"; read -u3 y; record "$?" "$y"; } 3</dev/fd/7';
  let execution = new DurableExecution(source, { fs, commands, signal: t.signal, limits: { maxInputBytes: 9 } });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read' && reads === 1) break;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'file-read-started') break;
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(reads, 2); t.mock.timers.tick(1001);
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read-assignment') break;
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, signal: t.signal, limits: { maxInputBytes: 999 } });
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations, signal: t.signal });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 2); assert.deepEqual(rows, [['142', 'one'], ['0', 'tail']]);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.inputBytes, 9); assert.equal(saved.limits.maxInputBytes, 9);
  } finally { await fs.destroy(); }
});

test('successful device reads clear their wake timer before assignment pauses', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  let signal: AbortSignal | undefined;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      read: async (_offset, _size, options) => { signal = options?.signal; return new TextEncoder().encode('ok\n'); },
      release: async () => {},
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const commands = new CommandRegistry(), source = 'read -t1 x </dev/fd/7';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read-assignment') break;
    assert.ok(signal); assert.equal(signal.aborted, false);
    const checkpoint = execution.snapshot(); t.mock.timers.tick(2000); assert.equal(signal.aborted, false);
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await execution.run(); assert.equal(execution.result.exitCode, 0); assert.equal(JSON.parse(execution.snapshot()).variables.x, 'ok');
  } finally { await fs.destroy(); }
});

test('long device deadlines rearm at the host timer ceiling instead of expiring early', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  let signal: AbortSignal | undefined;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      read: async (_offset, _size, options) => {
        signal = options?.signal;
        return new Promise<Uint8Array>((_resolve, reject) => {
          signal!.addEventListener('abort', () => { reject(signal!.reason); }, { once: true });
        });
      }, release: async () => {},
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const commands = new CommandRegistry(), execution = new DurableExecution('read -t2147484 x </dev/fd/7', { fs, commands, signal: t.signal });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read') break;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'file-read-started') break;
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.ok(signal); t.mock.timers.tick(2147483647); assert.equal(signal.aborted, false);
    t.mock.timers.tick(354); assert.equal(signal.aborted, true);
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-read-assignment') break; await execution.run(); assert.equal(execution.result.exitCode, 142);
  } finally { await fs.destroy(); }
});

for (const failure of ['caller', 'backend', 'foreign-timeout'] as const) test('device timeouts do not hide other failures: ' + failure, { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  const controller = new AbortController();
  const reason = failure === 'backend' ? new FsError('EIO') : new DOMException('External read failure', 'TimeoutError');
  let signal: AbortSignal | undefined, releases = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      read: async (_offset, _size, options) => {
        signal = options?.signal;
        return new Promise<Uint8Array>((_resolve, reject) => {
          signal!.addEventListener('abort', () => { reject(reason); }, { once: true });
        });
      }, release: async () => { releases++; },
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const execution = new DurableExecution('read -t1 x </dev/fd/7', { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'file-read-started') break;
    const pending = execution.run();
    const rejected = assert.rejects(pending, error => error === reason);
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.ok(signal);
    if (failure === 'caller') controller.abort(reason);
    else t.mock.timers.tick(1001);
    await rejected;
    assert.equal(execution.executionState, 'failed'); assert.throws(() => execution.snapshot(), /failed/);
    assert.equal(execution.files.size, 0); assert.equal(releases, 1);
  } finally { await fs.destroy(); }
});
