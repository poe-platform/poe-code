import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, resolveFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type DirectoryBinding, type DirectoryCloseRecovery } from './index.js';

for (const operation of ['releasedir', 'forget'] as const) test(`directory close acknowledges pause during ${operation}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('record /dir/*', { fs, commands }); let reached = false;
  for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-directory-close') { reached = true; break; }
  assert.ok(reached);
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let callsToBackend = 0;
  if (operation === 'releasedir') {
    const release = fs.releasedir.bind(fs);
    fs.releasedir = async (...args) => { callsToBackend++; started.resolve(); await finish.promise; return release(...args); };
  } else {
    const forget = fs.forget.bind(fs);
    fs.forget = async (...args) => { callsToBackend++; started.resolve(); await finish.promise; return forget(...args); };
  }
  const running = execution.run();
  try {
    await started.promise; let acknowledged = false; const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.deepEqual(calls, [['/dir/a']]); assert.ok(callsToBackend > 0); assert.equal(execution.directories.size, 0); assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const point of ['before-directory-close', 'directory-close-started', 'after-directory-close']) test(`directory close reconciles ${point} without repeating release`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/dir/a', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record /dir/*', execution = new DurableExecution(source, { fs, commands }); let recoveries = 0, releases = 0;
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directories)[0]!;
    for (const binding of execution.directories.values()) await binding.directory.release();
    const directories = new Map<string, DirectoryBinding>(); let binding: DirectoryBinding | undefined;
    if (point !== 'after-directory-close') {
      await mkdirFusePath(recoveredFs, '/retained'); const resolved = await resolveFusePath(recoveredFs, '/retained'), dh = await recoveredFs.opendir(resolved.ino);
      binding = { fs: recoveredFs, directory: { ino: resolved.ino, dh, release: async () => { throw new Error('Unexpected repeated release'); } } };
      directories.set(id, binding);
      const recovery: DirectoryCloseRecovery = async (context, request) => {
        recoveries++; assert.equal(context, binding); assert.equal(request.id, id); releases++;
        await recoveredFs.releasedir(resolved.ino, dh); await resolved.forget();
      };
      if (point === 'directory-close-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, directories }), /Missing directory close recovery/);
      let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, directories, directoryCloseRecoveries: new Map([[id, recovery]]) });
      for (let count = 0; count < 100 && restored.executionState !== 'finished'; count++) {
        await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, directories: restored.directories, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, invocations: restored.invocations });
      }
      assert.equal(restored.executionState, 'finished'); assert.equal(restored.directories.size, 0);
      assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0); assert.equal(JSON.parse(restored.snapshot()).pendingBytes, 0);
    } else {
      recoveredFs.releasedir = async () => { throw new Error('Unexpected repeated release'); };
      const restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands }); await restored.run();
      assert.equal(restored.directories.size, 0);
    }
    assert.deepEqual(calls, [['/dir/a']]); assert.equal(recoveries, point === 'after-directory-close' ? 0 : 1); assert.equal(releases, recoveries);
  } finally { await fs.destroy(); await recoveredFs.destroy(); }
});

test('live directory close rejects stale snapshots and duplicate recoveries before transferring ownership', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const source = ': /dir/*', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-directory-close') { reached = true; break; }
    assert.ok(reached); const prepared = execution.snapshot(); assert.equal((await execution.step()).kind, 'directory-close-started');
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directories)[0]!;
    assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions }), /Incompatible directory close/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, directoryCloseRecoveries: new Map([[id, () => {}]]) }), /Incompatible directory close recovery/);
    assert.equal(execution.snapshot(), snapshot);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions }); assert.throws(() => execution.snapshot(), /transferred/);
    await restored.run(); assert.equal(restored.directories.size, 0);
  } finally { await fs.destroy(); }
});

for (const reason of [new FsError('EACCES'), new Error('release failed')]) test(`directory close failures are fatal and never repeat release: ${reason.message}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const release = fs.releasedir.bind(fs); let releases = 0, calls = 0;
  fs.releasedir = async (...args) => { releases++; await release(...args); throw reason; };
  const execution = new DurableExecution('record /dir/*', { fs, commands: new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]) });
  try {
    await assert.rejects(execution.run(), error => error === reason); await assert.rejects(execution.step(), error => error === reason);
    assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.directories.size, 0);
  } finally { await fs.destroy(); }
});

test('directory close snapshot validation rejects malformed and contradictory receipts', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir');
  const source = ': /dir/*', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'after-directory-close') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directories)[0]!;
    for (const mutate of [
      state => { state.directories[id].close = true; },
      state => { state.directories[id].phase = 'read'; },
      state => { state.directories[id].read = { id: 'forged', phase: 'started' }; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state); assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run();
  } finally { await fs.destroy(); }
});

test('KILL retains an in-flight directory close through restore and releases once', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/dir');
  const source = 'record /dir/*'; let calls = 0, releases = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands });
  const release = fs.releasedir.bind(fs); fs.releasedir = async (...args) => { releases++; await finish.promise; return release(...args); };
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'directory-close-started') { reached = true; break; }
    assert.ok(reached); execution.deliverSignal('KILL', '0'); let collected = false;
    for (let count = 0; count < 80; count++) {
      await execution.step(); const snapshot = execution.snapshot();
      execution = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions });
      if (JSON.parse(snapshot).closingDirectory !== null) { collected = true; break; }
    }
    assert.ok(collected); assert.equal(execution.executionState, 'paused'); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.directories.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('a pending directory close lets a sibling pipeline command finish', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/dir');
  const release = fs.releasedir.bind(fs); fs.releasedir = async (...args) => { started.resolve(); await finish.promise; return release(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: async context => {
    if (context.args[0] === 'sibling') await started.promise; calls.push([...context.args]); return { exitCode: 0 };
  } }]);
  const source = 'record /dir/* | record sibling'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 160 && calls.length === 0; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.deepEqual(calls, [['sibling']]); finish.resolve(); await execution.run(); assert.deepEqual(calls, [['sibling'], ['/dir/*']]);
    assert.equal(execution.directories.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('directory close rejects an invalid recovery result before dispatching the enclosing command', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir'); let calls = 0;
  const source = 'record /dir/*', commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-directory-close') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directories)[0]!;
    const recovery = (async (binding: DirectoryBinding) => { await binding.directory.release(); return 'closed'; }) as unknown as DirectoryCloseRecovery;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, directoryCloseRecoveries: new Map([[id, recovery]]) });
    await assert.rejects(restored.run(), /Invalid directory close result/); assert.equal(calls, 0); assert.equal(restored.directories.size, 0);
  } finally { await fs.destroy(); }
});
