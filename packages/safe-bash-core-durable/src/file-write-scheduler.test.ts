import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile, openFuseFile, FsError } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileWriteRecovery } from './index.js';

test('file write ownership rejects stale snapshots and duplicate recovery before transfer', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), finish = Promise.withResolvers<void>();
  const write = fs.write!.bind(fs); let writes = 0;
  fs.write = async (...args) => { writes++; await finish.promise; return write(...args); };
  const source = 'x=abc; declare -p x > /result', execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-write') break;
    const before = execution.snapshot();
    assert.equal((await execution.step()).kind, 'file-write-started');
    const started = execution.snapshot(), state = JSON.parse(started), id = Object.keys(state.descriptions).find(id => state.descriptions[id].write)!;
    assert.throws(() => DurableExecution.restore(source, before, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Incompatible file write/);
    assert.throws(() => DurableExecution.restore(source, started, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings,
      fileWriteRecoveries: new Map([[state.descriptions[id].write.id, () => { throw new Error('Duplicate recovery'); }]]) }), /Incompatible file write recovery/);
    assert.equal(execution.snapshot(), started);
    const restored = DurableExecution.restore(source, started, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.throws(() => execution.snapshot(), /transferred/);
    finish.resolve(); await restored.run();
    assert.equal(writes, 1); assert.equal(restored.files.size, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'declare -- x="abc"\n');
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const point of ['before-file-write', 'after-file-write']) test(`file write snapshots validate receipts and cumulative reservations at ${point}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'x=abc; declare -p x > /result';
  const execution = new DurableExecution(source, { fs, commands, limits: { maxPendingBytes: 64, maxPendingOperations: 2 } });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), original = JSON.parse(snapshot), id = Object.keys(original.descriptions).find(id => original.descriptions[id].write)!;
    assert.ok(id); assert.equal(original.pendingOperations, 2); assert.equal(original.pendingBytes, 38);
    for (const mutate of [
      state => { state.descriptions[id].write.bytes[0] = 256; },
      state => { state.descriptions[id].write.bytes[0] = 120; },
      state => { state.descriptions[id].write.append = true; },
      state => { state.descriptions[id].write.position = '-1'; },
      state => { state.descriptions[id].write.phase = 'unknown'; },
      state => { state.descriptions[id].write.extra = true; },
      state => { state.descriptions[id].position = '99'; },
      state => { state.pendingBytes--; },
      state => { state.pendingOperations--; },
      state => { state.writes[0].offset++; },
      state => { state.descriptions[id].write.result = { count: 0 }; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingBytes: 37 } }), /Invalid/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingOperations: 1 } }), /Invalid/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingBytes: 999 } });
    await restored.run(); const final = JSON.parse(restored.snapshot());
    assert.equal(final.limits.maxPendingBytes, 64); assert.equal(final.pendingBytes, 0); assert.equal(final.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const limits of [{ maxPendingBytes: 37 }, { maxPendingOperations: 1 }]) test(`file write chunk reservations prevent dispatch beyond ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem(); let writes = 0, releases = 0;
  const release = fs.release.bind(fs); fs.release = async (...args) => { releases++; await release(...args); };
  fs.write = async () => { writes++; throw new Error('Unexpected dispatch'); };
  const execution = new DurableExecution('x=abc; declare -p x > /result', { fs, commands: new CommandRegistry(), limits });
  try {
    await assert.rejects(execution.run(), /Pending command IO limit/);
    assert.equal(writes, 0); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('file output bounds backend chunks and preserves raw bytes across restoration', async () => {
  const fs = createMemoryFuseFileSystem(), payload = Uint8Array.from({ length: 65540 }, (_, index) => index % 256), sizes: number[] = [];
  const write = fs.write!.bind(fs); fs.write = (...args) => { sizes.push(args[3].length); return write(...args); };
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { await context.stdout.write(payload); return { exitCode: 0 }; } }]);
  const source = 'emit > /result'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(sizes, [65536, 4]);
    assert.deepEqual(await readFuseFile(fs, '/result'), payload);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.outputBytes, payload.length); assert.equal(state.pendingBytes, 0); assert.equal(state.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const count of [0, -1, 0.5, NaN, 20]) test(`malformed regular write count ${count} fails and releases the retained file`, async () => {
  const fs = createMemoryFuseFileSystem(); let writes = 0, releases = 0;
  const release = fs.release.bind(fs); fs.release = async (...args) => { releases++; await release(...args); };
  fs.write = async () => { writes++; return count; };
  const execution = new DurableExecution('x=abc; declare -p x > /result', { fs, commands: new CommandRegistry() });
  try {
    await assert.rejects(execution.run(), error => error instanceof FsError && error.code === 'EIO');
    assert.equal(writes, 1); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const fixture of [
  { source: 'emit > /result', output: 'payload', append: false, calls: 1 },
  { source: 'emit >> /result', output: 'payload', append: true, calls: 1 },
  { source: 'x=payload; declare -p x > /result', output: 'declare -- x="payload"\n', append: false, calls: 0 },
]) test(`file output acknowledges pause while a backend write is pending: ${fixture.source}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const write = fs.write!.bind(fs), started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  let writes = 0, calls = 0;
  if (fixture.append) {
    const append = fs.append!.bind(fs);
    fs.append = async (...args) => { if (++writes === 1) { started.resolve(); await response.promise; } return append(...args); };
  } else fs.write = async (...args) => { if (++writes === 1) { started.resolve(); await response.promise; } return write(...args); };
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('payload')); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution(fixture.source, { fs, commands }), running = execution.run();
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
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), fixture.output);
    assert.equal(writes, 1); assert.equal(calls, fixture.calls); assert.equal(pausedWhilePending, true);
  } finally { response.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const append of [false, true]) test(`partial ${append ? 'append' : 'write'} progress returns to the scheduler between backend operations`, async () => {
  const fs = createMemoryFuseFileSystem(); let writes = 0;
  if (append) {
    const original = fs.append!.bind(fs);
    fs.append = (ino, fh, bytes, options) => { writes++; return original(ino, fh, bytes.subarray(0, 1), options); };
  } else {
    const original = fs.write!.bind(fs);
    fs.write = (ino, fh, offset, bytes, options) => { writes++; return original(ino, fh, offset, bytes.subarray(0, 1), options); };
  }
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    await context.stdout.write(new TextEncoder().encode('abc')); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution(`emit ${append ? '>>' : '>'} /result`, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const previous = writes; await execution.step(); assert.ok(writes - previous <= 1, 'a step performed multiple backend writes');
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(writes, 3);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'abc');
  } finally { await execution.run(); await fs.destroy(); }
});

for (const append of [false, true]) for (const point of ['before-file-write', 'file-write-started', 'after-file-write']) test(`file write recovery uses an explicit outcome at ${point}, append=${append}`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const output = 'declare -- x="abc"\n', payload = new TextEncoder().encode(output), source = `x=abc; declare -p x ${append ? '>>' : '>'} /result`;
  if (append) await writeFuseFile(fs, '/result', new TextEncoder().encode('prefix:'));
  const execution = new DurableExecution(source, { fs, commands });
  let recoveries = 0, writes = 0, releases = 0;
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot), id = Object.keys(state.descriptions).find(id => state.descriptions[id].write)!;
    assert.ok(id); const request = state.descriptions[id].write;
    await writeFuseFile(recoveredFs, '/retained', new TextEncoder().encode((append ? 'prefix:' : '') + output));
    const file = await openFuseFile(recoveredFs, '/retained', { flag: 'a', access: 'readwrite' });
    const files = new Map([[id, { fs: recoveredFs, file }]]);
    const release = file.release; file.release = async (...args) => { releases++; await release(...args); };
    recoveredFs.write = async () => { writes++; throw new Error('Unexpected backend write'); };
    recoveredFs.append = async () => { writes++; throw new Error('Unexpected backend append'); };
    if (point === 'file-write-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files }), /Missing file write recovery/);
    const recovery: FileWriteRecovery = (context, operation) => {
      recoveries++; assert.equal(context.fs, recoveredFs); assert.equal(operation.id, request.id); assert.equal(operation.append, append);
      assert.deepEqual(operation.bytes, payload); assert.equal(typeof operation.position, 'bigint');
      return append ? { count: payload.length, position: BigInt(7 + payload.length) } : payload.length;
    };
    let recovered = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files,
      ...(point === 'after-file-write' ? {} : { fileWriteRecoveries: new Map([[request.id, recovery]]) }) });
    assert.equal(recoveries, 0);
    for (let count = 0; count < 80 && recovered.executionState !== 'finished'; count++) {
      await recovered.step(); recovered = DurableExecution.restore(source, recovered.snapshot(), { fs: recoveredFs, commands, files: recovered.files, fileOpenings: recovered.fileOpenings, predicateChecks: recovered.predicateChecks, directoryChecks: recovered.directoryChecks, descriptorResolutions: recovered.descriptorResolutions, globStats: recovered.globStats, directoryOpenings: recovered.directoryOpenings });
    }
    assert.equal(recovered.executionState, 'finished'); assert.equal(writes, 0); assert.equal(recoveries, point === 'after-file-write' ? 0 : 1);
    assert.equal(releases, 1); assert.equal(recovered.files.size, 0);
    const final = JSON.parse(recovered.snapshot()); assert.equal(final.outputBytes, payload.length); assert.equal(final.pendingBytes, 0); assert.equal(final.pendingOperations, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(recoveredFs, '/retained')), (append ? 'prefix:' : '') + output);
  } finally { for (const binding of execution.files.values()) await binding.file.release(); await fs.destroy(); await recoveredFs.destroy(); }
});

for (const append of [false, true]) test(`partial ${append ? 'append' : 'write'} restores every boundary without duplicating accepted bytes`, async () => {
  const fs = createMemoryFuseFileSystem(); let writes = 0, calls = 0;
  if (append) {
    const original = fs.append!.bind(fs); fs.append = (ino, fh, bytes, options) => { writes++; return original(ino, fh, bytes.subarray(0, 1), options); };
  } else {
    const original = fs.write!.bind(fs); fs.write = (ino, fh, offset, bytes, options) => { writes++; return original(ino, fh, offset, bytes.subarray(0, 1), options); };
  }
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { calls++; await context.stdout.write(Uint8Array.of(97, 98, 99)); return { exitCode: 0 }; } }]);
  const source = `emit ${append ? '>>' : '>'} /result`; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(writes, 3); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'abc');
    const state = JSON.parse(execution.snapshot()); assert.equal(state.outputBytes, 3); assert.equal(state.pendingBytes, 0); assert.equal(state.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['abort', 'KILL'] as const) test(`pending file writes release their file on ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), controller = new AbortController();
  const reason = new Error('cancel file output'), release = fs.release.bind(fs); let releases = 0, cancelled = 0;
  fs.release = async (...args) => { releases++; await release(...args); };
  fs.write = async (_ino, _fh, _offset, _bytes, options) => new Promise((_resolve, reject) => {
    started.resolve(); options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
  });
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { await context.stdout.write(Uint8Array.of(97)); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('emit > /result', { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 60; count++) if ((await execution.step()).kind === 'file-write-started') break;
    await started.promise;
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else { execution.deliverSignal('KILL', '0'); await execution.run(); assert.equal(execution.result.exitCode, 137); }
    assert.equal(cancelled, 1); assert.equal(releases, 1); assert.equal(execution.files.size, 0); assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

test('a pending file write lets a sibling pipeline command publish output before releasing it', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), response = Promise.withResolvers<void>();
  const write = fs.write!.bind(fs); let writes = 0;
  fs.write = async (...args) => { writes++; started.resolve(); await response.promise; return write(...args); };
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(Uint8Array.of(97)); return { exitCode: 0 }; } },
    { name: 'supply', execute: async context => { await started.promise; await context.stdout.write(Uint8Array.of(98)); response.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'emit > /result | supply'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(writes, 1);
    assert.deepEqual(execution.result.stdout, Uint8Array.of(98)); assert.deepEqual(await readFuseFile(fs, '/result'), Uint8Array.of(97));
  } finally { response.resolve(); await fs.destroy(); }
});

test('concurrent partial writes share one retained cursor through recovery', async () => {
  const fs = createMemoryFuseFileSystem(); let writes = 0, calls = 0;
  const write = fs.write!.bind(fs); fs.write = (ino, fh, offset, bytes, options) => { writes++; return write(ino, fh, offset, bytes.subarray(0, 1), options); };
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => { calls++; await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } }]);
  const source = 'exec 3<> /result; emit 12 >&3 & emit ab >&3 & wait; exec 3>&-'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 260 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2); assert.equal(writes, 4);
    assert.deepEqual([...await readFuseFile(fs, '/result')].sort(), [...new TextEncoder().encode('12ab')]);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('read/write aliases observe the accepted write cursor after restoration', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/result', new TextEncoder().encode('abc'));
  const values: string[][] = [], commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(Uint8Array.of(88)); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { values.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'exec 3<> /result; emit >&3; read -N1 value <&3; record "$value"; exec 3>&-'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(values, [['b']]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'Xbc');
  } finally { await fs.destroy(); }
});

test('a command failure after a partial write preserves its original error and stops unsent bytes', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), reason = new Error('command failed');
  const write = fs.write!.bind(fs); let writes = 0, output!: Promise<void>;
  fs.write = async (ino, fh, offset, bytes, options) => { writes++; started.resolve(); await finish.promise; return write(ino, fh, offset, bytes.subarray(0, 1), options); };
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    output = Promise.resolve(context.stdout.write(Uint8Array.of(97, 98, 99))); await started.promise; throw reason;
  } }]);
  const execution = new DurableExecution('emit > /result', { fs, commands });
  try {
    const running = assert.rejects(execution.run(), error => error === reason); await started.promise;
    const rejected = assert.rejects(output, error => error === reason);
    const invocation = [...execution.invocations.values()][0]!.invocation;
    for (let count = 0; count < 100 && !invocation.failure; count++) await Promise.resolve();
    assert.equal(invocation.failure?.reason, reason); finish.resolve(); await running; await rejected;
    assert.equal(writes, 1); assert.deepEqual(await readFuseFile(fs, '/result'), Uint8Array.of(97)); assert.equal(execution.files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const accepted of [1, 3]) test(`cancelling a dispatched descriptor write retains ${accepted} accepted bytes and retires the request`, async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), operation = new AbortController(), reason = new Error('cancel output');
  const write = fs.write!.bind(fs); let writes = 0;
  fs.write = async (ino, fh, offset, bytes, options) => { writes++; started.resolve(); await finish.promise; return write(ino, fh, offset, bytes.subarray(0, accepted), options); };
  const commands = new CommandRegistry([{ name: 'emit', execute: async () => {
    await Promise.resolve();
    const invocation = [...execution.invocations.values()][0]!.invocation;
    await assert.rejects(invocation.writeDescriptor(1, Uint8Array.of(97, 98, 99), operation.signal), error => error === reason);
    return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('emit > /result', { fs, commands });
  try {
    const running = execution.run(); await started.promise; operation.abort(reason); finish.resolve(); await running;
    assert.equal(execution.result.exitCode, 0); assert.equal(writes, 1); assert.equal(execution.files.size, 0);
    assert.deepEqual(await readFuseFile(fs, '/result'), Uint8Array.of(97, 98, 99).subarray(0, accepted));
    const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingBytes, 0); assert.equal(state.pendingOperations, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});
