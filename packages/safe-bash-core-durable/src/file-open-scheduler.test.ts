import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile, readFuseFile, openFuseFile, FsError } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileOpenRecovery } from './index.js';

test('invalid acquisition recovery results fail execution before running the command', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = ': > /result; record'; let calls = 0;
  commands.register({ name: 'record', execute: async () => { calls++; return { exitCode: 0 }; } });
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-open') break;
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).openings)[0]!;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands,
      fileOpenRecoveries: new Map([[id, (() => null) as unknown as FileOpenRecovery]]) });
    await assert.rejects(restored.run(), /Invalid acquired file/);
    assert.equal(calls, 0); assert.equal(restored.files.size, 0); assert.equal(restored.fileOpenings.size, 0);
  } finally { await fs.destroy(); }
});

test('a held redirection acquisition lets its sibling pipeline stage finish', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const open = fs.open.bind(fs); let opens = 0, calls = 0;
  fs.open = async (...args) => { opens++; await finish.promise; return open(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: async () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(': < /result | record', { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      await execution.step();
      if (calls === 1 && opens === 1) break;
    }
    assert.equal(calls, 1); assert.equal(opens, 1); assert.equal(execution.fileOpenings.size, 1);
    assert.equal(execution.executionState, 'paused'); finish.resolve(); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.files.size, 0); assert.equal(execution.fileOpenings.size, 0);
  } finally { finish.resolve(); await execution.run(); await fs.destroy(); }
});

for (const operator of ['<', '>', '>>']) test(`redirection ${operator} acknowledges pause while opening its file`, async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const open = fs.open.bind(fs), release = fs.release.bind(fs); let opens = 0, releases = 0;
  fs.open = async (...args) => { opens++; started.resolve(); await finish.promise; return open(...args); };
  fs.release = async (...args) => { releases++; await release(...args); };
  const execution = new DurableExecution(`: ${operator} /result`, { fs, commands: new CommandRegistry() }), running = execution.run();
  try {
    await started.promise; let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged;
    if (!acknowledged) finish.resolve();
    await pausing; const snapshot = execution.snapshot(); finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.equal(execution.result.exitCode, 0); assert.equal(opens, 1); assert.equal(releases, 1);
    fs.open = open; fs.release = release;
    assert.deepEqual(await readFuseFile(fs, '/result'), operator === '>' ? new Uint8Array() : Uint8Array.of(97));
    assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const operator of ['<', '>', '>>', '<>']) test(`redirection ${operator} restores every acquisition boundary without opening again`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const open = fs.open.bind(fs), release = fs.release.bind(fs); let opens = 0, releases = 0;
  fs.open = (...args) => { opens++; return open(...args); }; fs.release = async (...args) => { releases++; await release(...args); };
  const commands = new CommandRegistry(), source = `: ${operator} /result`; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(opens, 1); assert.equal(releases, 1);
    assert.equal(execution.files.size, 0); assert.equal(execution.fileOpenings.size, 0);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingBytes, 0); assert.equal(state.pendingOperations, 0); assert.deepEqual(state.openings, {});
    fs.open = open; fs.release = release;
    assert.deepEqual(await readFuseFile(fs, '/result'), operator === '>' ? new Uint8Array() : Uint8Array.of(97));
  } finally { await fs.destroy(); }
});

for (const point of ['before-file-open', 'file-open-started', 'after-file-open']) test(`file acquisition explicitly reconciles at ${point} without reopening its path`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'x=abc; declare -p x > /result';
  await writeFuseFile(fs, '/result', Uint8Array.of(97)); await writeFuseFile(recoveredFs, '/retained', new Uint8Array());
  const execution = new DurableExecution(source, { fs, commands }); let recoveries = 0, opens = 0, releases = 0;
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot), id = Object.keys(state.openings)[0]!; assert.ok(id);
    const file = await openFuseFile(recoveredFs, '/retained', { flag: 'a', access: 'readwrite' }), release = file.release;
    file.release = async () => { releases++; await release(); };
    const files = new Map(point === 'after-file-open' ? [[id, { fs: recoveredFs, file }]] : []);
    const open = recoveredFs.open.bind(recoveredFs); recoveredFs.open = async () => { opens++; throw new Error('Unexpected open'); };
    const recovery: FileOpenRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, recoveredFs); assert.equal(request.id, id); assert.equal(request.path, '/result');
      assert.equal(request.mode, 'w'); assert.equal(request.permissions, 0o644); assert.equal(request.exclusive, false); return file;
    };
    if (point === 'file-open-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files }), /Missing file open recovery/);
    let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files,
      ...(point === 'after-file-open' ? {} : { fileOpenRecoveries: new Map([[id, recovery]]) }) });
    assert.equal(recoveries, 0);
    for (let count = 0; count < 100 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(recoveries, point === 'after-file-open' ? 0 : 1); assert.equal(opens, 0); assert.equal(releases, 1);
    recoveredFs.open = open; assert.equal(new TextDecoder().decode(await readFuseFile(recoveredFs, '/retained')), 'declare -- x="abc"\n');
    assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0);
  } finally {
    for (const binding of execution.fileOpenings.values()) { await binding.opening.finished; await binding.opening.result?.release(); }
    for (const binding of execution.files.values()) await binding.file.release();
    await fs.destroy(); await recoveredFs.destroy();
  }
});

for (const cancel of ['abort', 'KILL'] as const) test(`a held file acquisition responds to ${cancel} without leaking authority`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel open');
  await writeFuseFile(fs, '/result', Uint8Array.of(97)); let opens = 0, cancelled = 0;
  fs.open = async (_ino, options) => new Promise((_resolve, reject) => {
    opens++; options?.signal?.addEventListener('abort', () => { cancelled++; reject(options.signal!.reason); }, { once: true });
  });
  const execution = new DurableExecution(': < /result', { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-open-started') break;
    for (let count = 0; count < 100 && !opens; count++) await Promise.resolve();
    assert.equal(opens, 1);
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else { execution.deliverSignal('KILL', '0'); await execution.run(); assert.equal(execution.result.exitCode, 137); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0); }
    assert.equal(cancelled, 1); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('KILL before file acquisition prevents opening or truncating the file', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', Uint8Array.of(97)); let opens = 0;
  const open = fs.open.bind(fs); fs.open = (...args) => { opens++; return open(...args); };
  const execution = new DurableExecution(': > /result', { fs, commands: new CommandRegistry() });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-open') break;
    execution.deliverSignal('KILL', '0'); await execution.run();
    assert.equal(execution.result.exitCode, 137); assert.equal(opens, 0); assert.equal(execution.files.size, 0); assert.equal(execution.fileOpenings.size, 0);
    fs.open = open; assert.deepEqual(await readFuseFile(fs, '/result'), Uint8Array.of(97));
    const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
  } finally { await fs.destroy(); }
});

test('a cancelled opening restores its pending cleanup and releases a late acquired handle once', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const open = fs.open.bind(fs), release = fs.release.bind(fs); let opens = 0, releases = 0;
  fs.open = async (ino, options) => { opens++; await finish.promise; const retained = { ...options }; delete retained.signal; return open(ino, retained); };
  fs.release = async (...args) => { releases++; await release(...args); };
  const commands = new CommandRegistry(), source = ': < /result'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-open-started') break;
    for (let count = 0; count < 100 && !opens; count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0');
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-open-cancelled') break;
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    finish.resolve();
    for (let count = 0; count < 80 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(opens, 1); assert.equal(releases, 1);
    assert.equal(execution.files.size, 0); assert.equal(execution.fileOpenings.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const point of ['before-file-open', 'after-file-open']) test(`file acquisition rejects forged requests and lowered budgets at ${point}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const commands = new CommandRegistry(), source = ': < /result', execution = new DurableExecution(source, { fs, commands, limits: { maxPendingBytes: 14, maxPendingOperations: 1 } });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), original = JSON.parse(snapshot), id = Object.keys(original.openings)[0]!;
    assert.ok(id); assert.equal(original.pendingBytes, 7); assert.equal(original.pendingOperations, 1);
    for (const mutate of [
      state => { state.openings[id].path = '/forged'; },
      state => { state.openings[id].mode = 'w'; },
      state => { state.openings[id].permissions = 0o777; },
      state => { state.openings[id].exclusive = true; },
      state => { state.openings[id].descriptor = 'stdout'; },
      state => { state.openings[id].phase = 'unknown'; },
      state => { state.openings[id].extra = true; },
      state => { state.pendingBytes--; },
      state => { state.pendingOperations--; },
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'redirect').opening.fd = 99; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    for (const limits of [{ maxPendingBytes: 6 }, { maxPendingOperations: 0 }]) assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits }), /Invalid/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingBytes: 999 } });
    await restored.run(); const final = JSON.parse(restored.snapshot()); assert.equal(final.limits.maxPendingBytes, 14); assert.equal(final.pendingBytes, 0); assert.equal(final.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('live acquisition ownership rejects stale snapshots and duplicate recoveries before transfer', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const open = fs.open.bind(fs); let opens = 0; fs.open = async (...args) => { opens++; await finish.promise; return open(...args); };
  const commands = new CommandRegistry(), source = ': < /result', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-open') break;
    const before = execution.snapshot(); assert.equal((await execution.step()).kind, 'file-open-started');
    const started = execution.snapshot(), state = JSON.parse(started), id = Object.keys(state.openings)[0]!;
    assert.throws(() => DurableExecution.restore(source, before, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /incompatible file opening/);
    assert.throws(() => DurableExecution.restore(source, started, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings,
      fileOpenRecoveries: new Map([[id, () => { throw new Error('Unexpected recovery'); }]]) }), /Incompatible file open recovery/);
    assert.equal(execution.snapshot(), started);
    const restored = DurableExecution.restore(source, started, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.throws(() => execution.snapshot(), /transferred/); finish.resolve(); await restored.run();
    assert.equal(opens, 1); assert.equal(restored.files.size, 0); assert.equal(restored.fileOpenings.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('prepared forks sharing an opening map reject an operation dispatched by the other owner', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const commands = new CommandRegistry(), source = ': < /result', execution = new DurableExecution(source, { fs, commands }), controller = new AbortController();
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-open') break;
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, signal: controller.signal });
    assert.equal((await execution.step()).kind, 'file-open-started');
    const rejected = assert.rejects(restored.step(), /File opening was transferred/);
    for (let count = 0; count < 100; count++) await Promise.resolve();
    controller.abort(new Error('Stale opening was not rejected')); await rejected;
    await execution.run(); assert.equal(execution.result.exitCode, 0); assert.equal(execution.files.size, 0);
  } finally { await execution.run(); await fs.destroy(); }
});

for (const limits of [{ maxPendingBytes: 6 }, { maxPendingOperations: 0 }]) test(`file acquisition reserves its path and operation before dispatch under ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', Uint8Array.of(97)); let opens = 0;
  const open = fs.open.bind(fs); fs.open = (...args) => { opens++; return open(...args); };
  const execution = new DurableExecution(': > /result', { fs, commands: new CommandRegistry(), limits });
  try {
    await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(opens, 0); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
    fs.open = open; assert.deepEqual(await readFuseFile(fs, '/result'), Uint8Array.of(97));
  } finally { await fs.destroy(); }
});

test('completed acquisition failures restore their shell diagnostic without retrying the path', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', Uint8Array.of(97)); let opens = 0;
  fs.open = async () => { opens++; throw new FsError('EACCES', { message: 'denied acquisition' }); };
  const statuses: string[] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { statuses.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const source = ': < /result; record "$?"'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(opens, 1); assert.deepEqual(statuses, ['1']);
    assert.equal(new TextDecoder().decode(execution.result.stderr), "redirection: EACCES: denied acquisition '/result'\n");
    assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('acquisition cleanup errors remain fatal and release the opened handle once', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', Uint8Array.of(97));
  const failure = new FsError('EIO'), cleanup = new Error('open cleanup failed');
  const open = fs.open.bind(fs), getattr = fs.getattr.bind(fs), release = fs.release.bind(fs);
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined, releases = 0;
  fs.open = async (...args) => handle = await open(...args);
  fs.getattr = (...args) => { if (handle !== undefined && args[1] === handle) throw failure; return getattr(...args); };
  fs.release = async (...args) => { releases++; await release(...args); throw cleanup; };
  const execution = new DurableExecution(': < /result', { fs, commands: new CommandRegistry() });
  try {
    await assert.rejects(execution.run(), error => error instanceof FsError && error.code === 'EIO' && error.cause === failure);
    assert.equal(releases, 1); assert.equal(execution.fileOpenings.size, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
