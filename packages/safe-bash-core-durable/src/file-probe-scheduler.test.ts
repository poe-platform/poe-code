import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile, openFuseFile, readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileProbeRecovery } from './index.js';

test('a pending file readiness probe acknowledges pause without consuming its result', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  await writeFuseFile(fs, '/input', Uint8Array.of(97));
  let probes = 0;
  fs.probeRead = async () => { probes++; started.resolve(); await finish.promise; return 'ready'; };
  const execution = new DurableExecution('read -t0 </input', { fs, commands: new CommandRegistry() }), running = execution.run();
  try {
    await started.promise; let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged;
    if (!acknowledged) finish.resolve();
    await pausing; const snapshot = execution.snapshot(); finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.equal(execution.result.exitCode, 0); assert.equal(probes, 1); assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

test('a pending file readiness probe permits sibling pipeline output', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  await writeFuseFile(fs, '/input', Uint8Array.of(97));
  fs.probeRead = async () => { started.resolve(); await finish.promise; return 'ready'; };
  let supplied = false;
  const commands = new CommandRegistry([{ name: 'supply', execute: async context => {
    await started.promise; await context.stdout.write(Uint8Array.of(98)); supplied = true; finish.resolve(); return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('read -t0 </input | supply', { fs, commands }), running = execution.run();
  try {
    await started.promise;
    for (let count = 0; count < 200 && !supplied; count++) await Promise.resolve();
    const progressedWhilePending = supplied; finish.resolve(); await running;
    assert.deepEqual(execution.result.stdout, Uint8Array.of(98)); assert.equal(progressedWhilePending, true);
  } finally { finish.resolve(); await running; await fs.destroy(); }
});

for (const readiness of ['ready', 'blocked', 'unknown'] as const) for (const point of ['before-file-probe', 'file-probe-started', 'after-file-probe']) test(`file readiness restores ${readiness} at ${point} without observing it again`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'read -t0 </input';
  await writeFuseFile(fs, '/input', Uint8Array.of(97)); await writeFuseFile(recoveredFs, '/retained', Uint8Array.of(98));
  fs.probeRead = async () => readiness;
  const execution = new DurableExecution(source, { fs, commands }); let recoveries = 0, probes = 0, releases = 0;
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot), request = state.frames.find((frame: { kind: string }) => frame.kind === 'read').probe;
    const file = await openFuseFile(recoveredFs, '/retained', { flag: 'r' }), release = file.release;
    file.release = async () => { releases++; await release(); };
    const files = new Map([[request.descriptor, { fs: recoveredFs, file }]]);
    recoveredFs.probeRead = async () => { probes++; throw new Error('Unexpected probe'); };
    const recovery: FileProbeRecovery = (context, operation) => {
      recoveries++; assert.equal(context.fs, recoveredFs); assert.equal(operation.id, request.id); return readiness;
    };
    if (point === 'file-probe-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files }), /Missing file probe recovery/);
    let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files,
      ...(point === 'after-file-probe' ? {} : { fileProbeRecoveries: new Map([[request.id, recovery]]) }) });
    assert.equal(recoveries, 0);
    for (let count = 0; count < 80 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(restored.result.exitCode, readiness === 'ready' ? 0 : 1);
    assert.equal(probes, 0); assert.equal(recoveries, point === 'after-file-probe' ? 0 : 1); assert.equal(releases, 1);
    const final = JSON.parse(restored.snapshot()); assert.equal(final.inputBytes, 0); assert.equal(final.pendingBytes, 0); assert.equal(final.pendingOperations, 0);
  } finally { for (const binding of execution.files.values()) await binding.file.release(); await fs.destroy(); await recoveredFs.destroy(); }
});

for (const point of ['before-file-probe', 'file-probe-started', 'after-file-probe']) test(`a trap can poll and read the same descriptor after ${point}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = []; await writeFuseFile(fs, '/input', new TextEncoder().encode('a\nb\n'));
  let probes = 0; fs.probeRead = async () => ++probes === 1 ? 'ready' : 'blocked';
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `exec 3</input; trap 'read -t0 -u3; record trap "$?"; read -u3 value' USR1; read -t0 -u3; record main "$?" "$value"; exec 3<&-`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    execution.deliverSignal('USR1', '0');
    for (let count = 0; count < 180 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['trap', '1'], ['main', '0', 'a']]); assert.equal(probes, 2);
    assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['abort', 'KILL'] as const) test(`a held readiness probe cancels and releases its handle on ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel readiness');
  await writeFuseFile(fs, '/input', Uint8Array.of(97)); let cancelled = 0, releases = 0;
  const release = fs.release.bind(fs); fs.release = async (...args) => { releases++; await release(...args); };
  fs.probeRead = async (_ino, _fh, options) => new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true }));
  const execution = new DurableExecution('read -t0 </input', { fs, commands: new CommandRegistry(), signal: controller.signal });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'file-probe-started') break;
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else { execution.deliverSignal('KILL', '0'); await execution.run(); assert.equal(execution.result.exitCode, 137); }
    assert.equal(cancelled, 1); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('an accepted probe retains its original descriptor when a trap replaces the descriptor slot', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', Uint8Array.of(97)); await writeFuseFile(fs, '/other', Uint8Array.of(98));
  let probes = 0; fs.probeRead = async () => { probes++; return 'ready'; };
  const source = `exec 3</input; trap 'exec 3</other' USR1; read -t0 -u3; read -N1 -u3 value; exec 3<&-`, commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'after-file-probe') break;
    execution.deliverSignal('USR1', '0');
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(probes, 1); assert.equal(JSON.parse(execution.snapshot()).variables.value, 'b');
    assert.deepEqual(await readFuseFile(fs, '/input'), Uint8Array.of(97)); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('KILL before a prepared readiness probe prevents backend dispatch', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', Uint8Array.of(97)); let probes = 0;
  fs.probeRead = async () => { probes++; return 'ready'; };
  const execution = new DurableExecution('read -t0 </input', { fs, commands: new CommandRegistry() });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-probe') break;
    execution.deliverSignal('KILL', '0'); await execution.run();
    assert.equal(execution.result.exitCode, 137); assert.equal(probes, 0); assert.equal(execution.files.size, 0);
    assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
  } finally { await fs.destroy(); }
});

for (const point of ['before-file-probe', 'after-file-probe']) test(`probe receipts reject tampering and tightened quotas at ${point}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'read -t0'; await writeFuseFile(fs, '/input', Uint8Array.of(97));
  const execution = new DurableExecution(source, { fs, commands, stdin: { fs, file: await openFuseFile(fs, '/input', { flag: 'r' }) }, limits: { maxPendingBytes: 0, maxPendingOperations: 1 } });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === point) break;
    const snapshot = execution.snapshot(), original = JSON.parse(snapshot), frameIndex = original.frames.findIndex((frame: { kind: string }) => frame.kind === 'read'), id = original.frames[frameIndex].probe.descriptor;
    assert.equal(original.pendingBytes, 0); assert.equal(original.pendingOperations, 1);
    for (const mutate of [
      state => { state.frames[frameIndex].probe.id = ''; },
      state => { state.frames[frameIndex].probe.descriptor = 'stdin'; },
      state => { state.frames[frameIndex].probe.readiness = 'bad'; },
      state => { state.frames[frameIndex].probe.extra = true; },
      state => { state.frames[frameIndex].timeout = 1; },
      state => { state.pendingOperations = 0; },
      state => { state.pendingBytes = 1; },
      state => { if (point === 'before-file-probe') state.descriptions[id].probe.phase = 'done'; else state.descriptions[id].probe = { id: state.frames[frameIndex].probe.id, phase: 'prepared' }; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingOperations: 0 } }), /Invalid/);
    if (point === 'after-file-probe') assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings,
      fileProbeRecoveries: new Map([[original.frames[frameIndex].probe.id, () => 'ready']]) }), /Incompatible file probe recovery/);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, limits: { maxPendingOperations: 999 } });
    await restored.run(); const final = JSON.parse(restored.snapshot()); assert.equal(final.pendingOperations, 0); assert.equal(final.limits.maxPendingOperations, 1);
  } finally { await fs.destroy(); }
});

test('file probe ownership rejects stale snapshots and duplicate recovery without transferring handles', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'read -t0 </input', finish = Promise.withResolvers<void>();
  await writeFuseFile(fs, '/input', Uint8Array.of(97)); let probes = 0;
  fs.probeRead = async () => { probes++; await finish.promise; return 'ready'; };
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'before-file-probe') break;
    const before = execution.snapshot(); assert.equal((await execution.step()).kind, 'file-probe-started');
    const started = execution.snapshot(), state = JSON.parse(started), request = state.frames.find((frame: { kind: string }) => frame.kind === 'read').probe;
    assert.throws(() => DurableExecution.restore(source, before, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Incompatible file probe/);
    assert.throws(() => DurableExecution.restore(source, started, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings,
      fileProbeRecoveries: new Map([[request.id, () => 'ready']]) }), /Incompatible file probe recovery/);
    assert.equal(execution.snapshot(), started);
    const restored = DurableExecution.restore(source, started, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.throws(() => execution.snapshot(), /transferred/); finish.resolve(); await restored.run();
    assert.equal(probes, 1); assert.equal(restored.files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('probe operation quotas reject dispatch while retaining zero input bytes', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', Uint8Array.of(97)); let probes = 0;
  fs.probeRead = async () => { probes++; return 'ready'; };
  const execution = new DurableExecution('read -t0 </input', { fs, commands: new CommandRegistry(), limits: { maxPendingOperations: 0 } });
  try { await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(probes, 0); assert.equal(execution.files.size, 0); }
  finally { await fs.destroy(); }
});

test('child shells launched by a trap do not inherit ownership of an accepted readiness receipt', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = []; await writeFuseFile(fs, '/input', Uint8Array.of(97));
  let probes = 0; fs.probeRead = async () => ++probes === 1 ? 'ready' : 'blocked';
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `exec 3</input; trap '(read -t0 -u3; record sub "$?"); { read -t0 -u3; record bg "$?"; } & wait' USR1; read -t0 -u3; record main "$?"; exec 3<&-`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'after-file-probe') break;
    execution.deliverSignal('USR1', '0');
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['sub', '1'], ['bg', '1'], ['main', '0']]); assert.equal(probes, 3);
    assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('a trap exit retires an accepted readiness receipt during unwind', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', Uint8Array.of(97));
  const commands = new CommandRegistry(), source = `trap 'exit 7' USR1; read -t0 </input`; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'after-file-probe') break;
    execution.deliverSignal('USR1', '0');
    for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
    assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
