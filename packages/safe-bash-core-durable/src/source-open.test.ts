import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, openFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileOpenRecovery } from './index.js';

test('source acquisition acknowledges pause while its backend open is pending', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record'));
  const open = fs.open.bind(fs); let opens = 0, calls = 0;
  fs.open = async (...args) => { opens++; started.resolve(); await finish.promise; return open(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('source /script', { fs, commands }), running = execution.run();
  try {
    await started.promise; let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const heldPause = acknowledged; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.equal(opens, 1); assert.equal(calls, 1); assert.equal(heldPause, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

test('source acquisition permits a sibling pipeline stage to complete', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>();
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record source'));
  const open = fs.open.bind(fs); let opens = 0;
  fs.open = async (...args) => { opens++; await finish.promise; return open(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('source /script | record sibling', { fs, commands });
  try {
    for (let count = 0; count < 100; count++) { await execution.step(); if (calls.length && opens) break; }
    assert.equal(opens, 1); assert.equal(execution.fileOpenings.size, 1); assert.deepEqual(calls, [['sibling']]);
    finish.resolve(); await execution.run(); assert.deepEqual(calls, [['sibling'], ['source']]);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.files.size, 0);
  } finally { finish.resolve(); await execution.run(); await fs.destroy(); }
});

test('source PATH search restores each acquisition without retrying completed candidates', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new TextEncoder().encode('record'));
  await mkdirFusePath(fs, '/denied'); await writeFuseFile(fs, '/denied/script', new TextEncoder().encode('unexpected'));
  const open = fs.open.bind(fs); let opens = 0, calls = 0;
  fs.open = (...args) => { if (++opens === 1) throw new FsError('EACCES'); return open(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'PATH=/missing:/denied:/; source script'; let execution = new DurableExecution(source, { fs, commands });
  const paths: unknown[] = [];
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), snapshot = execution.snapshot();
      if (event.kind === 'before-file-open') paths.push(Object.values(JSON.parse(snapshot).openings)[0]);
      execution = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(opens, 2); assert.equal(calls, 1);
    assert.deepEqual(paths.map(value => (value as { path: string }).path), ['/denied/script', '//script']);
    assert.equal(execution.files.size, 0); assert.equal(execution.fileOpenings.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const point of ['before-file-open', 'file-open-started', 'after-file-open']) test(`source acquisition reconciles ${point} using its retained file`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/script', new TextEncoder().encode('record original'));
  await writeFuseFile(recoveredFs, '/retained', new TextEncoder().encode('record recovered'));
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'source /script', execution = new DurableExecution(source, { fs, commands }); let recoveries = 0, releases = 0;
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).openings)[0]!; assert.ok(id);
    const file = await openFuseFile(recoveredFs, '/retained', { flag: 'r' }), release = file.release;
    file.release = async () => { releases++; await release(); };
    recoveredFs.open = async () => { throw new Error('Unexpected path reopen'); };
    const files = new Map(point === 'after-file-open' ? [[id, { fs: recoveredFs, file }]] : []);
    const recovery: FileOpenRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, recoveredFs); assert.equal(request.path, '/script'); assert.equal(request.mode, 'r'); assert.equal(request.id, id); return file;
    };
    if (point === 'file-open-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files }), /Missing file open recovery/);
    let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files,
      ...(point === 'after-file-open' ? {} : { fileOpenRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 160 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.deepEqual(calls, [['recovered']]); assert.equal(recoveries, point === 'after-file-open' ? 0 : 1); assert.equal(releases, 1);
    assert.equal(restored.files.size, 0); assert.equal(restored.fileOpenings.size, 0); assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0);
  } finally {
    for (const binding of execution.fileOpenings.values()) { await binding.opening.finished; await binding.opening.result?.release(); }
    for (const binding of execution.files.values()) await binding.file.release();
    await fs.destroy(); await recoveredFs.destroy();
  }
});

for (const point of ['before-file-open', 'file-open-started']) test(`KILL cancels source acquisition at ${point} before its body runs`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new TextEncoder().encode('record'));
  let opens = 0, cancelled = 0, calls = 0;
  fs.open = async (_ino, options) => new Promise((_resolve, reject) => {
    opens++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'source /script'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    if (point === 'file-open-started') for (let count = 0; count < 100 && !opens; count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(calls, 0);
    assert.equal(opens, point === 'before-file-open' ? 0 : 1); assert.equal(cancelled, opens); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
  } finally { await fs.destroy(); }
});

test('source acquisition preserves a fatal backend error identity', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new Uint8Array());
  const reason = new Error('source open failed'); fs.open = async () => { throw reason; };
  const execution = new DurableExecution('source /script', { fs, commands: new CommandRegistry() });
  try { await assert.rejects(execution.run(), error => error === reason); assert.equal(execution.files.size, 0); assert.equal(execution.fileOpenings.size, 0); }
  finally { await fs.destroy(); }
});

test('source acquisition validates its search cursor, request and retained ownership before transfer', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/script', new Uint8Array());
  const source = 'source /script', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'after-file-open') break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).openings)[0]!;
    for (const mutate of [
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'source').search.index = 99; },
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'source').search.value = 99; },
      state => { delete state.frames.find((frame: { kind: string }) => frame.kind === 'source').search; },
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'source').opening.id = 'forged'; },
      state => { state.openings[id].path = '/forged'; },
      state => { state.openings[id].permissions = 0; },
      state => { state.retained = []; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

for (const point of ['before-source-read', 'before-descriptor-resolution', 'descriptor-resolution-started', 'after-descriptor-resolution', 'before-file-open']) test(`source PATH selection handles a signal at ${point}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ['first', 'second']) {
    await mkdirFusePath(fs, '/' + name); await writeFuseFile(fs, '/' + name + '/script', new TextEncoder().encode('record ' + name));
  }
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = "trap 'PATH=/second' USR1; PATH=/first; source script"; let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!signalled && event.kind === point) { execution.deliverSignal('USR1', '0'); signalled = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(calls, [[point === 'before-source-read' ? 'second' : 'first']]);
    assert.equal(JSON.parse(execution.snapshot()).variables.PATH, '/second');
  } finally { await fs.destroy(); }
});

test('cancelled source acquisition releases a late handle after restoring its unwind', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/script', new TextEncoder().encode('record'));
  const open = fs.open.bind(fs), release = fs.release.bind(fs); let opens = 0, releases = 0, calls = 0;
  fs.open = async (ino, options) => { opens++; await finish.promise; const retained = { ...options }; delete retained.signal; return open(ino, retained); };
  fs.release = async (...args) => { releases++; return release(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'source /script'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-open-started') break;
    for (let count = 0; count < 100 && !opens; count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0'); let cancelled = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-open-cancelled') { cancelled = true; break; }
    assert.equal(cancelled, true);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); finish.resolve();
    for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
    assert.equal(opens, 1); assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
    assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});
