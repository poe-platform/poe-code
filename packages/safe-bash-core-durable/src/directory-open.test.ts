import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, resolveFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type DirectoryOpenRecovery } from './index.js';

for (const operation of ['lookup', 'opendir'] as const) test(`pathname expansion acknowledges pause during directory ${operation}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const lookup = fs.lookup.bind(fs), opendir = fs.opendir.bind(fs), started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  let requests = 0;
  if (operation === 'lookup') fs.lookup = async (...args) => { if (++requests === 1) { started.resolve(); await response.promise; } return lookup(...args); };
  else fs.opendir = async (...args) => { requests++; started.resolve(); await response.promise; return opendir(...args); };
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
    assert.deepEqual(calls, [['/dir/a']]); assert.ok(requests > 0);
    assert.equal(pausedWhilePending, true);
  } finally { response.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const point of ['before-directory-open', 'directory-open-started', 'after-directory-open']) test(`directory acquisition reconciles ${point} without reopening its path`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/original', new Uint8Array());
  await mkdirFusePath(recoveredFs, '/retained'); await writeFuseFile(recoveredFs, '/retained/recovered', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record /dir/*', execution = new DurableExecution(source, { fs, commands }); let recoveries = 0, releases = 0;
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directoryOpenings)[0]!; assert.ok(id);
    const resolved = await resolveFusePath(recoveredFs, '/retained'), dh = await recoveredFs.opendir(resolved.ino);
    const binding = { fs: recoveredFs, directory: { ino: resolved.ino, dh, release: async () => { releases++; await recoveredFs.releasedir(resolved.ino, dh); await resolved.forget(); } } };
    recoveredFs.opendir = async () => { throw new Error('Unexpected directory reopen'); };
    const directories = new Map(point === 'after-directory-open' ? [[id, binding]] : []);
    const recovery: DirectoryOpenRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, recoveredFs); assert.equal(request.path, '/dir/'); assert.equal(request.id, id); return binding;
    };
    if (point === 'directory-open-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, directories }), /Missing directory open recovery/);
    let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, directories,
      ...(point === 'after-directory-open' ? {} : { directoryOpenRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 120 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, directories: restored.directories, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.deepEqual(calls, [['/dir/recovered']]); assert.equal(releases, 1);
    assert.equal(recoveries, point === 'after-directory-open' ? 0 : 1); assert.equal(restored.directories.size, 0); assert.equal(restored.directoryOpenings.size, 0);
    const state = JSON.parse(restored.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
  } finally {
    for (const binding of execution.directoryOpenings.values()) { await binding.opening.finished; await binding.opening.result?.directory.release(); }
    for (const binding of execution.directories.values()) await binding.directory.release();
    await fs.destroy(); await recoveredFs.destroy();
  }
});

for (const cancel of ['before', 'started', 'abort']) test(`directory acquisition cancels at ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const controller = new AbortController(), reason = new Error('stop directory acquisition'); let opens = 0, cancelled = 0, calls = 0;
  fs.opendir = async (_ino, options) => new Promise((_resolve, reject) => {
    opens++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'record /dir/*'; let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === (cancel === 'before' ? 'before-directory-open' : 'directory-open-started')) break;
    if (cancel !== 'before') for (let count = 0; count < 200 && !opens; count++) await Promise.resolve();
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else {
      execution.deliverSignal('KILL', '0');
      for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
    }
    assert.equal(opens, cancel === 'before' ? 0 : 1); assert.equal(cancelled, opens); assert.equal(calls, 0); assert.equal(execution.directories.size, 0); assert.equal(execution.directoryOpenings.size, 0);
  } finally { await fs.destroy(); }
});

test('cancelled directory acquisition restores and releases a late handle once', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/dir');
  const open = fs.opendir.bind(fs), release = fs.releasedir.bind(fs); let opens = 0, releases = 0;
  fs.opendir = async (ino) => { opens++; await finish.promise; return open(ino); };
  fs.releasedir = async (...args) => { releases++; return release(...args); };
  const commands = new CommandRegistry(), source = ': /dir/*'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'directory-open-started') break;
    for (let count = 0; count < 200 && !opens; count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0'); let cancelled = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'directory-open-cancelled') { cancelled = true; break; }
    assert.equal(cancelled, true);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); finish.resolve();
    for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(opens, 1); assert.equal(releases, 1);
    assert.equal(execution.directories.size, 0); assert.equal(execution.directoryOpenings.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('directory acquisition validates requests, reservation and ownership before transferring resources', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const commands = new CommandRegistry(), source = ': /dir/*', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'after-directory-open') break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directoryOpenings)[0]!;
    for (const mutate of [
      state => { state.directoryOpenings[id].path = '/forged'; },
      state => { state.directoryOpenings[id].phase = 'prepared'; },
      state => { state.directoryOpenings[id].cancelled = 1; },
      state => { state.directories[id].offset = '9'; },
      state => { state.pendingOperations--; },
      state => { state.pendingBytes--; },
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'glob').opening = 'forged'; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run(); assert.equal(execution.directories.size, 0);
  } finally { await fs.destroy(); }
});

for (const limits of [{ maxPendingBytes: 4 }, { maxPendingOperations: 0 }]) test(`directory acquisition reserves its request before dispatch: ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); let opens = 0;
  const open = fs.opendir.bind(fs); fs.opendir = (...args) => { opens++; return open(...args); };
  const execution = new DurableExecution(': /dir/*', { fs, commands: new CommandRegistry(), limits });
  try { await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(opens, 0); assert.equal(execution.directoryOpenings.size, 0); }
  finally { await fs.destroy(); }
});

test('live directory acquisition rejects stale snapshots and duplicate recoveries before transfer', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/dir');
  const open = fs.opendir.bind(fs); let opens = 0; fs.opendir = async (...args) => { opens++; await finish.promise; return open(...args); };
  const commands = new CommandRegistry(), source = ': /dir/*', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-directory-open') break;
    const prepared = execution.snapshot(); assert.equal((await execution.step()).kind, 'directory-open-started');
    const started = execution.snapshot(), id = Object.keys(JSON.parse(started).directoryOpenings)[0]!;
    assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, directoryOpenings: execution.directoryOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats }), /incompatible directory opening/);
    assert.throws(() => DurableExecution.restore(source, started, { fs, commands, directoryOpenings: execution.directoryOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats,
      directoryOpenRecoveries: new Map([[id, () => { throw new Error('Unexpected recovery'); }]]) }), /Incompatible directory open recovery/);
    assert.equal(execution.snapshot(), started);
    const restored = DurableExecution.restore(source, started, { fs, commands, directoryOpenings: execution.directoryOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats });
    assert.throws(() => execution.snapshot(), /transferred/); finish.resolve(); await restored.run();
    assert.equal(opens, 1); assert.equal(restored.directories.size, 0); assert.equal(restored.directoryOpenings.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('prepared directory forks reject an acquisition dispatched by the other owner', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const commands = new CommandRegistry(), source = ': /dir/*', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-directory-open') break;
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryOpenings: execution.directoryOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats });
    assert.equal((await execution.step()).kind, 'directory-open-started');
    await assert.rejects(restored.step(), /Directory opening was transferred/); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.directories.size, 0);
  } finally { await fs.destroy(); }
});

test('invalid directory recovery results fail before the enclosing command', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'record /dir/*', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-directory-open') break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directoryOpenings)[0]!;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands,
      directoryOpenRecoveries: new Map([[id, (() => null) as unknown as DirectoryOpenRecovery]]) });
    await assert.rejects(restored.run(), /Invalid acquired directory/); assert.equal(calls, 0);
    assert.equal(restored.directoryOpenings.size, 0); assert.equal(restored.directories.size, 0);
  } finally { await fs.destroy(); }
});

test('pending directory acquisition allows its sibling pipeline stage to complete', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const open = fs.opendir.bind(fs); let opens = 0; fs.opendir = async (...args) => { opens++; await finish.promise; return open(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('record /dir/* | record sibling', { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'after-command' && calls.length) break;
    assert.deepEqual(calls, [['sibling']]); assert.equal(opens, 1); assert.equal(execution.directoryOpenings.size, 1);
    finish.resolve(); await execution.run(); assert.deepEqual(calls, [['sibling'], ['/dir/a']]); assert.equal(execution.directories.size, 0);
  } finally { finish.resolve(); await execution.run(); await fs.destroy(); }
});
