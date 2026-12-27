import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type GlobStatRecovery } from './index.js';

for (const source of ['record /dir/*/leaf', 'shopt -s globstar; record /dir/**']) test(`pathname inspection acknowledges pause: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  await writeFuseFile(fs, '/dir/sub/leaf', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands }), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let reached = false;
  for (let count = 0; count < 200; count++) if ((await execution.step()).kind === 'before-glob-stat') { reached = true; break; }
  assert.ok(reached);
  const lookup = fs.lookup.bind(fs); let requests = 0;
  fs.lookup = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return lookup(...args); };
  const running = execution.run();
  try {
    await started.promise; let acknowledged = false;
    const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged;
    if (!acknowledged) finish.resolve();
    await pausing; const snapshot = execution.snapshot(); finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot);
    execution.resume(); await running;
    assert.equal(calls.length, 1); assert.equal(execution.result.exitCode, 0);
    assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const point of ['before-glob-inspect', 'glob-inspect-started', 'after-glob-inspect']) for (const result of ['file', null] as const) test(`pathname inspection reconciles ${point}, result=${result}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  if (result) await writeFuseFile(fs, '/dir/sub/leaf', new Uint8Array());
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record /dir/*/leaf', execution = new DurableExecution(source, { fs, commands }); let recoveries = 0;
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).globStats)[0]!;
    for (const binding of execution.globStats.values()) await binding.observation.finished;
    fs.lookup = async () => { throw new Error('Unexpected repeated pathname inspection'); };
    if (point === 'glob-inspect-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands }), /Missing pathname inspection recovery/);
    const recovery: GlobStatRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, fs); assert.equal(request.id, id); assert.equal(request.path, '/dir/sub/leaf'); assert.equal(request.followFinal, false); return result;
    };
    let restored = DurableExecution.restore(source, snapshot, { fs, commands,
      ...(point === 'after-glob-inspect' ? {} : { globStatRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 100 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, globStats: restored.globStats, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.deepEqual(calls, [[result ? '/dir/sub/leaf' : '/dir/*/leaf']]);
    assert.equal(recoveries, point === 'after-glob-inspect' ? 0 : 1); assert.equal(restored.globStats.size, 0);
    assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0); assert.equal(JSON.parse(restored.snapshot()).pendingBytes, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['before', 'started', 'abort']) test(`pathname inspection cancels at ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  const controller = new AbortController(), reason = new Error('stop pathname inspection'); let lookups = 0, cancelled = 0, calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'record /dir/*/leaf'; let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-glob-inspect') { reached = true; break; }
    assert.ok(reached);
    fs.lookup = async (_ino, _name, options) => new Promise((_resolve, reject) => {
      lookups++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
    });
    if (cancel !== 'before') { assert.equal((await execution.step()).kind, 'glob-inspect-started'); for (let count = 0; count < 200 && !lookups; count++) await Promise.resolve(); }
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else {
      execution.deliverSignal('KILL', '0');
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, globStats: execution.globStats });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
      assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0);
    }
    assert.equal(lookups, cancel === 'before' ? 0 : 1); assert.equal(cancelled, lookups); assert.equal(calls, 0); assert.equal(execution.globStats.size, 0);
  } finally { await fs.destroy(); }
});

test('pathname inspection validates requests, results and ownership before transferring authority', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  const source = ': /dir/*/leaf', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'after-glob-inspect') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).globStats)[0]!;
    for (const mutate of [
      state => { state.globStats[id].path = '/forged'; },
      state => { state.globStats[id].followFinal = true; },
      state => { state.globStats[id].result = 'invalid'; },
      state => { state.globStats[id].result = ['file']; },
      state => { state.globStats[id].phase = 'started'; },
      state => { state.globStats[id].cancelled = 1; },
      state => { state.pendingOperations--; },
      state => { state.pendingBytes--; },
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'glob').stat = 'forged'; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, globStats: execution.globStats }), /Invalid/);
      assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run();
  } finally { await fs.destroy(); }
});

for (const failure of [new FsError('EIO'), new Error('broken inspection')]) test(`unexpected pathname inspection failure remains fatal: ${failure.message}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  const execution = new DurableExecution(': /dir/*/leaf', { fs, commands: new CommandRegistry() });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-glob-inspect') { reached = true; break; }
    assert.ok(reached); fs.lookup = async () => { throw failure; };
    await assert.rejects(execution.run(), reason => reason === failure || reason instanceof Error && reason.cause === failure); assert.equal(execution.globStats.size, 0);
  } finally { await fs.destroy(); }
});

test('live pathname inspection rejects stale owners and duplicate recovery before transfer', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  const source = ': /dir/*/leaf', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-glob-inspect') { reached = true; break; }
    assert.ok(reached); const prepared = execution.snapshot();
    assert.equal((await execution.step()).kind, 'glob-inspect-started');
    const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).globStats)[0]!;
    assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, globStats: execution.globStats }), /incompatible pathname inspection/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, globStats: execution.globStats,
      globStatRecoveries: new Map([[id, () => null]]) }), /Incompatible pathname inspection recovery/);
    assert.equal(execution.snapshot(), snapshot);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, globStats: execution.globStats });
    assert.throws(() => execution.snapshot(), /transferred/); await restored.run(); assert.equal(restored.globStats.size, 0);
  } finally { await fs.destroy(); }
});

test('prepared pathname inspection forks reject a lookup dispatched by the other owner', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  const source = ': /dir/*/leaf', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-glob-inspect') { reached = true; break; }
    assert.ok(reached);
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, globStats: execution.globStats });
    assert.equal((await execution.step()).kind, 'glob-inspect-started');
    await assert.rejects(restored.step(), /Pathname inspection was transferred/); await execution.run();
  } finally { await fs.destroy(); }
});

for (const invalid of [undefined, 1, 'invalid', {}]) test(`invalid pathname reconciliation fails before the enclosing command: ${JSON.stringify(invalid)}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true }); let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'record /dir/*/leaf', execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-glob-inspect') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).globStats)[0]!;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, globStatRecoveries: new Map([[id, (() => invalid) as unknown as GlobStatRecovery]]) });
    await assert.rejects(restored.run(), /Invalid pathname inspection result/); assert.equal(calls, 0); assert.equal(restored.globStats.size, 0);
  } finally { await fs.destroy(); }
});

test('pending pathname inspection allows its sibling pipeline stage to finish', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/dir/sub', { recursive: true });
  await writeFuseFile(fs, '/dir/sub/leaf', new Uint8Array());
  const lookup = fs.lookup.bind(fs); fs.lookup = async (...args) => { if (new TextDecoder().decode(args[1]) === 'leaf') await finish.promise; return lookup(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = 'record /dir/*/leaf | record sibling'; let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, directories: execution.directories, invocations: execution.invocations });
      if (event.kind === 'glob-inspect-started' && calls.length) { reached = true; break; }
    }
    assert.ok(reached); assert.deepEqual(calls, [['sibling']]); finish.resolve(); await execution.run();
    assert.deepEqual(calls, [['sibling'], ['/dir/sub/leaf']]); assert.equal(execution.globStats.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('pathname inspection acknowledges pause during lookup-reference release', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true }); await writeFuseFile(fs, '/dir/sub/leaf', new Uint8Array());
  const source = ': /dir/*/leaf', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), forget = fs.forget.bind(fs); let releases = 0;
  let reached = false;
  for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-glob-inspect') { reached = true; break; }
  assert.ok(reached);
  fs.forget = async (...args) => { if (++releases === 1) { started.resolve(); await finish.promise; } return forget(...args); };
  const running = execution.run();
  try {
    await started.promise; let acknowledged = false; const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve(); for (const binding of execution.globStats.values()) await binding.observation.finished;
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running; assert.equal(pausedWhilePending, true); assert.ok(releases > 0);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

test('pathname inspection reserves path bytes before dispatch', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/dir/sub', { recursive: true }); let inspections = 0;
  const lookup = fs.lookup.bind(fs); fs.lookup = (...args) => { if (new TextDecoder().decode(args[1]) === 'leaf') inspections++; return lookup(...args); };
  const execution = new DurableExecution(': /dir/*/leaf', { fs, commands: new CommandRegistry(), limits: { maxPendingBytes: 10 } });
  try { await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(inspections, 0); assert.equal(execution.globStats.size, 0); }
  finally { await fs.destroy(); }
});

test('cancelled pathname inspection retains cleanup through restore and discards a late result', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/dir/sub', { recursive: true }); await writeFuseFile(fs, '/dir/sub/leaf', new Uint8Array());
  const source = ': /dir/*/leaf', commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs); let lookups = 0, releases = 0;
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-glob-inspect') { reached = true; break; }
    assert.ok(reached);
    fs.lookup = async (ino, name) => { if (new TextDecoder().decode(name) === 'leaf') { lookups++; await finish.promise; } return lookup(ino, name); };
    fs.forget = async (...args) => { releases++; return forget(...args); };
    assert.equal((await execution.step()).kind, 'glob-inspect-started');
    for (let count = 0; count < 200 && !lookups; count++) await Promise.resolve(); assert.equal(lookups, 1);
    execution.deliverSignal('KILL', '0'); let cancelled = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'glob-inspect-cancelled') { cancelled = true; break; }
    assert.ok(cancelled);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, globStats: execution.globStats }); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, globStats: execution.globStats });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(lookups, 1); assert.ok(releases > 0);
    assert.equal(execution.globStats.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0); assert.equal(JSON.parse(execution.snapshot()).pendingBytes, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});
