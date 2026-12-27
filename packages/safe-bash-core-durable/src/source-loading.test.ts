import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, openFuseFile } from '@poe-code/safe-fs/core';
import { FsError, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('regular source loading acknowledges pause while a backend read is pending', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record captured'));
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  const read = fs.read.bind(fs); let reads = 0;
  fs.read = async (...args) => { if (++reads === 1) { started.resolve(); await response.promise; } return read(...args); };
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('source /script', { fs, commands });
  const running = execution.run();
  try {
    await started.promise;
    let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged;
    if (!acknowledged) response.resolve(); // Let the unmodified implementation finish without hanging the regression.
    await pausing;
    const snapshot = execution.snapshot(); response.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot);
    execution.resume(); await running;
    assert.deepEqual(calls, [['captured']]); assert.equal(reads, 2);
    assert.equal(pausedWhilePending, true);
  } finally { response.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const boundary of ['before-file-read', 'file-read-started', 'after-file-read'] as const) test(`source loading recovers explicitly at ${boundary}`, async () => {
  const fs = createMemoryFuseFileSystem(), restoredFs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record original'));
  await writeFuseFile(restoredFs, '/script', new TextEncoder().encode('record replaced'));
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'source /script', execution = new DurableExecution(source, { fs, commands });
  let recoveries = 0, reads = 0;
  restoredFs.read = async (_ino, _fh, position) => { reads++; assert.ok(position > 0n); return new Uint8Array(); };
  try {
    for (let count = 0; count < 20; count++) if ((await execution.step()).kind === boundary) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    const loading = state.frames.find((frame: { kind: string }) => frame.kind === 'source').loading;
    const pending = state.descriptions[loading.descriptor].read;
    const files = new Map([[loading.descriptor, { fs: restoredFs, file: await openFuseFile(restoredFs, '/script', { flag: 'r' }) }]]);
    if (boundary === 'file-read-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files }), /Missing file read recovery/);
    const restored = DurableExecution.restore(source, snapshot, { fs: restoredFs, commands, files,
      ...(boundary === 'after-file-read' ? {} : { fileReadRecoveries: new Map([[pending.id, () => { recoveries++; return new TextEncoder().encode('record reconciled'); }]]) }),
    });
    assert.equal(recoveries, 0); await restored.run();
    assert.deepEqual(calls, [[boundary === 'after-file-read' ? 'original' : 'reconciled']]);
    assert.equal(recoveries, boundary === 'after-file-read' ? 0 : 1); assert.equal(reads, 1);
    assert.equal(restored.files.size, 0);
    for (const binding of execution.files.values()) await binding.file.release();
  } finally { await fs.destroy(); await restoredFs.destroy(); }
});

for (const stage of ['read', 'release']) test(`source loading preserves fatal ${stage} failure identity and releases only once`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new TextEncoder().encode('record'));
  const reason = stage === 'read' ? new Error('backend failed') : new FsError('EIO');
  const release = fs.release.bind(fs); let releases = 0, calls = 0;
  fs.release = async (...args) => { releases++; await release(...args); if (stage === 'release') throw reason; };
  if (stage === 'read') fs.read = async () => { throw reason; };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('source /script; record', { fs, commands });
  try {
    await assert.rejects(execution.run(), error => error === reason);
    await assert.rejects(execution.step(), error => error === reason);
    assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['abort', 'KILL'] as const) test(`source loading cancels a pending read and closes once on ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new Uint8Array());
  const controller = new AbortController(), reason = new Error('stop loading');
  const release = fs.release.bind(fs); let releases = 0, cancelled = 0;
  fs.release = async (...args) => { releases++; return release(...args); };
  fs.read = async (_ino, _fh, _offset, _size, options) => new Promise<Uint8Array>((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const execution = new DurableExecution('source /script', { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    for (let count = 0; count < 20; count++) if ((await execution.step()).kind === 'file-read-started') break;
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else { execution.deliverSignal('KILL', '0'); await execution.run(); assert.equal(execution.result.exitCode, 137); }
    assert.equal(cancelled, 1); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('a pending regular source read lets another pipeline stage supply its result', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new TextEncoder().encode('record loaded'));
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  const read = fs.read.bind(fs); let reads = 0;
  fs.read = async (...args) => { if (++reads === 1) { started.resolve(); await response.promise; } return read(...args); };
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'supply', execute: async () => { await started.promise; response.resolve(); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'source /script | supply'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['loaded']]); assert.equal(reads, 2);
  } finally { response.resolve(); await fs.destroy(); }
});

test('source loading rejects corrupt cursor, buffer and ownership snapshots before transferring handles', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new TextEncoder().encode('record'));
  const commands = new CommandRegistry(), source = 'source /script', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 20; count++) if ((await execution.step()).kind === 'before-file-read') break;
    const snapshot = execution.snapshot();
    for (const mutation of ['descriptor', 'bytes', 'position', 'phase', 'source', 'error', 'retained']) {
      const bad = JSON.parse(snapshot), frame = bad.frames.find((frame: { kind: string }) => frame.kind === 'source');
      if (mutation === 'descriptor') frame.loading.descriptor = 'stdin';
      else if (mutation === 'bytes') frame.loading.bytes = [65];
      else if (mutation === 'position') bad.descriptions[frame.loading.descriptor].position = '1';
      else if (mutation === 'phase') frame.phase = 'release';
      else if (mutation === 'source') frame.source = 'record forged';
      else if (mutation === 'error') frame.loading.error = 'unexpected';
      else bad.retained = [];
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(bad), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/, mutation);
    }
    assert.equal(execution.snapshot(), snapshot); await execution.run();
  } finally { await fs.destroy(); }
});

for (const result of [[], null, new Uint8Array(65537)]) test(`source backend contract failures remain fatal, result=${result === null ? 'null' : result.length}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new TextEncoder().encode('record'));
  fs.read = async () => result as Uint8Array;
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('source /script; record', { fs, commands });
  try {
    await assert.rejects(execution.run()); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
    assert.equal(execution.executionState, 'failed');
  } finally { await fs.destroy(); }
});

test('source loading retains partial input and a read failure without executing a partial body', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new Uint8Array());
  let reads = 0;
  const bytes = new TextEncoder().encode('record partial;');
  fs.read = async () => { if (++reads === 1) return bytes; throw new FsError('EIO'); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'source /script; record "$?"'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 60 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, [['1']]);
    assert.equal(reads, 2); assert.equal(JSON.parse(execution.snapshot()).inputBytes, bytes.length);
    assert.match(new TextDecoder().decode(execution.result.stderr), /source: \/script: EIO/);
  } finally { await fs.destroy(); }
});

for (const child of ['(record child) &', 'record child | :', 'source <(record child)', 'coproc { record child; }; wait']) test(`signals during source capture retain nested source and child ownership: ${child}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record body "$value"'));
  await writeFuseFile(fs, '/handler', new TextEncoder().encode(`value=changed; ${child}`));
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'trap "source /handler" USR1; source /script; wait';
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'file-read-started') { execution.deliverSignal('USR1', '0'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls.toSorted(), [['body', 'changed'], ['child']]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const failure of [undefined, new FsError('EIO')] as const) test(`source loading restores every read and close boundary, failure=${!!failure}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record captured'));
  const read = fs.read.bind(fs), release = fs.release.bind(fs); let reads = 0, releases = 0;
  fs.read = async (...args) => { reads++; if (failure) throw failure; return read(...args); };
  fs.release = async (...args) => { releases++; return release(...args); };
  const calls: string[][] = [], events: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'source /script; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); events.push(event.kind);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls, failure ? [['1']] : [['captured'], ['0']]);
    assert.equal(reads, failure ? 1 : 2); assert.equal(releases, 1);
    assert.equal(execution.files.size, 0);
    for (const kind of ['before-file-read', 'file-read-started', 'after-file-read', 'before-close']) assert.ok(events.includes(kind), kind);
  } finally { await fs.destroy(); }
});
