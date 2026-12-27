import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, createMemoryFuseFileSystem, statFusePath, openFuseFile, type FuseDescriptorSource } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileReadRecovery } from './index.js';

test('a pending device read permits a checkpoint before the backend returns bytes', async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<Uint8Array>();
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      read: async () => { started.resolve(); return response.promise; },
      release: async () => {},
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const execution = new DurableExecution('read x </dev/fd/7', { fs, commands: new CommandRegistry() });
  const running = execution.run();
  try {
    await started.promise;
    let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const checkpointedWhilePending = acknowledged;
    await pausing;
    const checkpoint = execution.snapshot();
    response.resolve(new TextEncoder().encode('done\n'));
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), checkpoint);
    execution.resume(); await running;
    assert.equal(checkpointedWhilePending, true);
    assert.equal(JSON.parse(execution.snapshot()).variables.x, 'done');
  } finally { response.resolve(new Uint8Array()); await fs.destroy(); }
});

test('a pending device read lets a sibling pipeline command finish queued IO', async () => {
  const backing = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), attr = await statFusePath(backing, '/dev/null');
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<Uint8Array>();
  let reads = 0;
  const descriptor: FuseDescriptorSource = {
    identity: {}, getattr: async () => attr, access: async () => {},
    open: async () => ({
      getattr: async () => attr,
      read: async () => { reads++; started.resolve(); return response.promise; },
      release: async () => {},
    }),
  };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? descriptor : undefined });
  const commands = new CommandRegistry([{ name: 'supply', execute: async context => {
    await started.promise;
    await context.stdout.write(new TextEncoder().encode('queued\n'));
    response.resolve(new TextEncoder().encode('device\n')); return { exitCode: 0 };
  } }]);
  const source = 'read x </dev/fd/7 | supply';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'queued\n');
  } finally { response.resolve(new Uint8Array()); await fs.destroy(); }
});

for (const point of ['before-file-read', 'file-read-started', 'after-file-read'] as const) test('file reads recover explicitly without reopening or replaying: ' + point, async () => {
  const fs = createMemoryFuseFileSystem(), restoredFs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('original\n'));
  await writeFuseFile(restoredFs, '/input', new TextEncoder().encode('changed\n'));
  const source = 'read x </input', execution = new DurableExecution(source, { fs, commands });
  let normalReads = 0, recoveries = 0;
  restoredFs.read = async () => { normalReads++; throw new Error('Unexpected reread'); };
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const id = Object.keys(state.descriptions).find(id => state.descriptions[id].kind === 'file')!;
    const request = state.descriptions[id].read;
    assert.ok(request);
    const files = new Map([[id, { fs: restoredFs, file: await openFuseFile(restoredFs, '/input', { flag: 'r' }) }]]);
    if (point === 'file-read-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files }), /Missing file read recovery/);
    const recovery: FileReadRecovery = (context, operation) => {
      recoveries++; assert.equal(context.fs, restoredFs); assert.equal(operation.id, request.id);
      assert.equal(operation.position, '0'); assert.equal(operation.size, 65536);
      return new TextEncoder().encode('reconciled\n');
    };
    let restored = DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files,
      ...(point === 'after-file-read' ? {} : { fileReadRecoveries: new Map([[request.id, recovery]]) }) });
    assert.equal(recoveries, 0); // Restore itself never runs external work.
    for (let count = 0; count < 100 && restored.executionState !== 'finished'; count++) {
      await restored.step();
      restored = DurableExecution.restore(source, restored.snapshot(), { fs: restoredFs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(normalReads, 0);
    assert.equal(recoveries, point === 'after-file-read' ? 0 : 1);
    assert.equal(JSON.parse(restored.snapshot()).variables.x, point === 'after-file-read' ? 'original' : 'reconciled');
    assert.equal(restored.files.size, 0);
    for (const binding of execution.files.values()) await binding.file.release();
  } finally { await fs.destroy(); await restoredFs.destroy(); }
});

test('completed EOF is checkpointed without another backend read', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new Uint8Array());
  let reads = 0; const read = fs.read.bind(fs); fs.read = (...args) => { reads++; return read(...args); };
  const source = 'read x </input'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 1); assert.equal(execution.result.exitCode, 1);
    assert.equal(JSON.parse(execution.snapshot()).inputBytes, 0);
  } finally { await fs.destroy(); }
});

test('late bytes are reconciled even when a restored device deadline has expired', async t => {
  let now = 100_000; t.mock.method(Date, 'now', () => now);
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const restoredFs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const rows: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = '{ read -t1 x; record "$?" "$x"; read y; record "$?" "$y"; } </dev/zero';
  const execution = new DurableExecution(source, { fs, commands });
  let recovered = 0;
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-read-started') break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const id = Object.keys(state.descriptions).find(id => state.descriptions[id].kind === 'file')!;
    const request = state.descriptions[id].read; now += 2000;
    const files = new Map([[id, { fs: restoredFs, file: await openFuseFile(restoredFs, '/dev/zero', { flag: 'r' }) }]]);
    restoredFs.read = async () => { throw new Error('Unexpected reread'); };
    const restored = DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files, fileReadRecoveries: new Map([[request.id, context => {
      recovered++; assert.equal(context.signal.aborted, true); return new TextEncoder().encode('late\n');
    }]]) });
    await restored.run();
    assert.equal(recovered, 1); assert.deepEqual(rows, [['142', ''], ['0', 'late']]);
    for (const binding of execution.files.values()) await binding.file.release();
  } finally { await fs.destroy(); await restoredFs.destroy(); }
});

test('read receipts validate sizes, positions, phases and reservations before transfer', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('a\n'));
  let reads = 0; const read = fs.read.bind(fs); fs.read = (...args) => { reads++; return read(...args); };
  const source = 'read x', execution = new DurableExecution(source, { fs, commands, stdin: { fs, file: await openFuseFile(fs, '/input', { flag: 'r' }) }, limits: { maxInputBytes: 3, maxPendingBytes: 4, maxPendingOperations: 1 } });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-read') break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const id = Object.keys(state.descriptions).find(id => state.descriptions[id].kind === 'file')!;
    assert.equal(state.pendingBytes, 4); assert.equal(state.pendingOperations, 1); assert.equal(reads, 0);
    for (const [name, value] of [['size', 65537], ['size', 0], ['position', '1'], ['phase', 'unknown'], ['bytes', []], ['deadline', -1], ['id', '']] as const) {
      const bad = JSON.parse(snapshot); bad.descriptions[id].read[name] = value;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    }
    const bad = JSON.parse(snapshot); bad.pendingBytes = 0;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingBytes: 3 } }), /Invalid/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingBytes: 999 } });
    await restored.run();
    assert.equal(reads, 1); const final = JSON.parse(restored.snapshot());
    assert.equal(final.limits.maxPendingBytes, 4); assert.equal(final.pendingBytes, 0); assert.equal(final.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('live read ownership rejects stale receipts and duplicate recovery before transferring files', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new TextEncoder().encode('a\n'));
  const source = 'read x </input', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-read') break;
    const prepared = execution.snapshot();
    const event = await execution.step(); assert.equal(event.kind, 'file-read-started');
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const id = Object.keys(state.descriptions).find(id => state.descriptions[id].kind === 'file')!;
    const request = state.descriptions[id].read;
    assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Incompatible file read/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings,
      fileReadRecoveries: new Map([[request.id, () => new Uint8Array()]]) }), /Incompatible file read recovery/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.throws(() => execution.snapshot(), /transferred/);
    await assert.rejects(execution.step(), /transferred/);
    await restored.run(); assert.equal(JSON.parse(restored.snapshot()).variables.x, 'a');
  } finally { await fs.destroy(); }
});

test('registered commands retain their pending input request while a backend read is checkpointed', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode('abc'));
  let reads = 0, calls = 0; const read = fs.read.bind(fs); fs.read = (...args) => { reads++; return read(...args); };
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'copy </input'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(reads, 2); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'abc');
  } finally { await fs.destroy(); }
});

test('cancelling a pending read aborts the backend and releases its handle once', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new Uint8Array());
  const controller = new AbortController(), reason = new Error('Cancel pending read');
  let cancelled = 0, released = 0; const release = fs.release.bind(fs);
  fs.release = async (...args) => { released++; return release(...args); };
  fs.read = async (_ino, _fh, _offset, _size, options) => new Promise<Uint8Array>((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const execution = new DurableExecution('read x </input', { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-read-started') break;
    released = 0; controller.abort(reason);
    await assert.rejects(execution.run(), error => error === reason);
    assert.equal(cancelled, 1); assert.equal(released, 1); assert.equal(execution.files.size, 0);
    assert.throws(() => execution.snapshot(), /failed/);
  } finally { await fs.destroy(); }
});

test('KILL unwinds a pending device read and cancels it before closing the descriptor', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new Uint8Array());
  let cancelled = 0;
  fs.read = async (_ino, _fh, _offset, _size, options) => new Promise<Uint8Array>((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const source = 'read x </input', commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-read-started') break;
    execution.deliverSignal('KILL');
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(cancelled, 1);
    assert.equal(execution.files.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('read reservations reject before starting a backend that exceeds the pending memory ceiling', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new Uint8Array()); let reads = 0;
  fs.read = async () => { reads++; return new Uint8Array(); };
  const execution = new DurableExecution('read x </input', { fs, commands, limits: { maxPendingBytes: 0 } });
  try {
    await assert.rejects(execution.run(), /limit/i); assert.equal(reads, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('a signal diagnostic queues behind the same descriptor read and survives restoration', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/io', new Uint8Array());
  const response = Promise.withResolvers<Uint8Array>(); let reads = 0, writes = 0;
  fs.read = async () => ++reads === 1 ? response.promise : new Uint8Array();
  const write = fs.write!.bind(fs); fs.write = async (...args) => { writes++; return write(...args); };
  const source = 'exec 3<>/io; trap "missing 2>&3" USR1; read -u3 x; exec 3>&-';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 180; count++) if ((await execution.step()).kind === 'file-read-started') break;
    execution.deliverSignal('USR1');
    let queued = false;
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'before-shell-write') { queued = true; break; }
    }
    assert.equal(queued, true); assert.equal(writes, 0);
    const checkpoint = execution.snapshot(), state = JSON.parse(checkpoint);
    const originalFiles = execution.files, files = new Map(), recoveries = new Map<string, FileReadRecovery>();
    for (const [id, description] of Object.entries(state.descriptions)) if ((description as { kind: string }).kind === 'file') {
      files.set(id, { fs, file: await openFuseFile(fs, '/io', { flag: 'a', access: 'readwrite' }) });
      recoveries.set(state.descriptions[id].read.id, () => new TextEncoder().encode('unread\n'));
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, files, fileReadRecoveries: recoveries });
    response.resolve(new TextEncoder().encode('unread\n'));
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(writes, 1); assert.equal(reads, 2);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.variables.x, ''); assert.equal(saved.inputBytes, 0);
    assert.equal(saved.pendingBytes, 0); assert.equal(saved.pendingOperations, 0);
    for (const binding of originalFiles.values()) await binding.file.release();
  } finally { response.resolve(new Uint8Array()); await fs.destroy(); }
});

for (const result of ['oversize', 'invalid', 'unexpected-timeout'] as const) test('invalid file read reconciliation fails before consumption: ' + result, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await writeFuseFile(fs, '/input', new Uint8Array()); let reads = 0;
  fs.read = async () => { reads++; return new Uint8Array(); };
  const source = 'read x </input', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-read') break;
    const state = JSON.parse(execution.snapshot());
    const id = Object.keys(state.descriptions).find(id => state.descriptions[id].kind === 'file')!;
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings,
      fileReadRecoveries: new Map([[state.descriptions[id].read.id, () => result === 'oversize' ? new Uint8Array(65537) : result === 'invalid' ? 'bad' as unknown as Uint8Array : null]]) });
    await assert.rejects(restored.run(), { code: 'EIO' });
    assert.equal(reads, 0); assert.equal(restored.files.size, 0); assert.throws(() => restored.snapshot(), /failed/);
  } finally { await fs.destroy(); }
});
