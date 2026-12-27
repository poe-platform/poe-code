import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, openFuseFile } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const identity of ['hostname', 'passwd']) test(`prompt ${identity} loading acknowledges pause during a pending read`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, `/etc/${identity}`, new TextEncoder().encode(identity === 'hostname' ? 'node.example\n' : 'user:x:101:101::/:/bin/sh\n'));
  fs.readChild = async () => { throw new FsError('ENOTSUP'); };
  fs.readAll = async () => { throw new FsError('ENOTSUP'); };
  const read = fs.read.bind(fs), started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  let reads = 0;
  fs.read = async (...args) => { if (++reads === 1) { started.resolve(); await response.promise; } return read(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = identity === 'hostname' ? "x='\\H'; record \"${x@P}\"" : "x='\\u'; record \"${x@P}\"";
  const execution = new DurableExecution(source, { fs, commands, predicateIdentity: { effectiveUid: 101 } });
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
    assert.deepEqual(calls, [[identity === 'hostname' ? 'node.example' : 'user']]); assert.equal(reads, 2);
    assert.equal(pausedWhilePending, true);
  } finally { response.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const boundary of ['before-file-read', 'file-read-started', 'after-file-read'] as const) test(`prompt identity reconciles a detached read at ${boundary}`, async () => {
  const fs = createMemoryFuseFileSystem(), restoredFs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  const bytes = new TextEncoder().encode('node.example\n');
  await writeFuseFile(fs, '/etc/hostname', bytes); await writeFuseFile(restoredFs, '/retained', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "x='\\H'; record \"${x@P}\"", execution = new DurableExecution(source, { fs, commands });
  let reads = 0, recovered = 0;
  restoredFs.read = async (_ino, _fh, position) => { reads++; assert.equal(position, BigInt(bytes.length)); return new Uint8Array(); };
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === boundary) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const loading = state.frames.find((frame: { kind: string }) => frame.kind === 'prompt').loading;
    const request = state.descriptions[loading.descriptor].read;
    const files = new Map([[loading.descriptor, { fs: restoredFs, file: await openFuseFile(restoredFs, '/retained', { flag: 'r' }) }]]);
    if (boundary === 'file-read-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files }), /Missing file read recovery/);
    const restored = DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files,
      ...(boundary === 'after-file-read' ? {} : { fileReadRecoveries: new Map([[request.id, () => { recovered++; return bytes; }]]) }),
    });
    assert.equal(recovered, 0); await restored.run();
    assert.deepEqual(calls, [['node.example']]); assert.equal(reads, 1);
    assert.equal(recovered, boundary === 'after-file-read' ? 0 : 1); assert.equal(restored.files.size, 0);
    for (const binding of execution.files.values()) await binding.file.release();
  } finally { await fs.destroy(); await restoredFs.destroy(); }
});

for (const stage of ['read', 'release', 'invalid'] as const) test(`prompt loading preserves fatal ${stage} failures and closes once`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/hostname', new TextEncoder().encode('node.example\n'));
  const reason = new FsError('EIO'), release = fs.release.bind(fs); let releases = 0, calls = 0;
  fs.release = async (...args) => { releases++; await release(...args); if (stage === 'release') throw reason; };
  if (stage === 'read') fs.read = async () => { throw reason; };
  if (stage === 'invalid') fs.read = async () => [] as unknown as Uint8Array;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution("x='\\H'; record \"${x@P}\"", { fs, commands });
  try {
    await assert.rejects(execution.run(), error => stage === 'invalid' ? error instanceof FsError : error === reason);
    assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.files.size, 0); assert.equal(execution.executionState, 'failed');
  } finally { await fs.destroy(); }
});

for (const child of ['(record child) &', 'record child | :', 'source <(record child)', 'coproc { record child; }; wait']) test(`prompt loading retains its owner when a signal launches ${child}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/hostname', new TextEncoder().encode('node.example\n'));
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap '${child}' USR1; x='\\H'; record "\${x@P}"; wait`;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'file-read-started') { execution.deliverSignal('USR1', '0'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.deepEqual(calls.toSorted(), [['child'], ['node.example']]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['abort', 'KILL'] as const) test(`prompt loading cancels its backend on ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/hostname', new TextEncoder().encode('node.example\n'));
  const controller = new AbortController(), reason = new Error('stop prompt');
  const release = fs.release.bind(fs); let releases = 0, cancelled = 0;
  fs.release = async (...args) => { releases++; return release(...args); };
  fs.read = async (_ino, _fh, _offset, _size, options) => new Promise<Uint8Array>((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const execution = new DurableExecution("x='\\H'; record \"${x@P}\"", { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === 'file-read-started') break;
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else { execution.deliverSignal('KILL', '0'); await execution.run(); assert.equal(execution.result.exitCode, 137); }
    assert.equal(cancelled, 1); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const budget of ['maxInputBytes', 'maxReadBytes']) test(`prompt loading enforces ${budget} before running commands`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/hostname', new TextEncoder().encode('node.example\n'));
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = "x='\\H'; record \"${x@P}\"";
  let execution = new DurableExecution(source, { fs, commands, limits: { [budget]: 12 } });
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 60 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { [budget]: 1000000 } });
      }
    }, (error: unknown) => error instanceof FsError && error.code === 'EFBIG');
    assert.equal(calls, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('prompt loading rejects corrupt cursor, bytes, identity and close ownership', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/hostname', new TextEncoder().encode('node.example\n'));
  const source = "x='\\H'; record \"${x@P}\"", commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 40; count++) if ((await execution.step()).kind === 'before-file-read') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['descriptor', 'position', 'bytes', 'phase', 'retained', 'unavailable', 'identity']) {
      const bad = JSON.parse(snapshot), frame = bad.frames.find((frame: { kind: string }) => frame.kind === 'prompt');
      const loading = frame.loading;
      if (mutation === 'descriptor') loading.descriptor = 'stdin';
      else if (mutation === 'position') bad.descriptions[loading.descriptor].position = '1';
      else if (mutation === 'bytes') loading.bytes = [65];
      else if (mutation === 'phase') loading.phase = 'release';
      else if (mutation === 'retained') bad.retained = [];
      else if (mutation === 'unavailable') loading.unavailable = true;
      else frame.identity.hostname = 'forged';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/, mutation);
    }
    assert.equal(execution.snapshot(), snapshot); await execution.run();
  } finally { await fs.destroy(); }
});

test('a pending prompt read lets a sibling pipeline command deliver its result', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/hostname', new TextEncoder().encode('node.example\n'));
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  const read = fs.read.bind(fs); let reads = 0;
  fs.read = async (...args) => { if (++reads === 1) { started.resolve(); await response.promise; } return read(...args); };
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'supply', execute: async () => { await started.promise; response.resolve(); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = "x='\\H'; record \"${x@P}\" | supply";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['node.example']]); assert.equal(reads, 2);
    assert.equal(execution.files.size, 0);
  } finally { response.resolve(); await fs.destroy(); }
});

for (const failure of [false, true]) test(`prompt identity loading restores every read and close boundary, unavailable=${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/etc/hostname', new TextEncoder().encode('node.example\n'));
  fs.readChild = async () => { throw new FsError('ENOTSUP'); };
  fs.readAll = async () => { throw new FsError('ENOTSUP'); };
  const read = fs.read.bind(fs), release = fs.release.bind(fs); let reads = 0, releases = 0;
  fs.read = async (...args) => { reads++; if (failure) throw new FsError('EACCES'); return read(...args); };
  fs.release = (...args) => { releases++; return release(...args); };
  const calls: string[][] = [], events: string[] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "x='\\H'; record \"${x@P}\"";
  let execution = new DurableExecution(source, { fs, commands, env: { HOSTNAME: 'fallback' } });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      events.push((await execution.step()).kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [[failure ? 'fallback' : 'node.example']]);
    assert.equal(reads, failure ? 1 : 2); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
    for (const kind of ['before-file-read', 'file-read-started', 'after-file-read', 'before-close']) assert.ok(events.includes(kind), kind);
  } finally { await fs.destroy(); }
});
