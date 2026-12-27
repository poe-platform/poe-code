import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, mkdirFusePath, symlinkFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type DirectoryCheckRecovery } from './index.js';

for (const source of ['cd /target; record', 'pushd /target; record', 'pushd -n /target; popd; record']) for (const operation of ['lookup', 'access', 'forget'] as const) test(`directory change acknowledges pause during ${operation}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target');
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let requests = 0;
  const original = fs[operation].bind(fs);
  if (operation === 'lookup') {
    const lookup = original as typeof fs.lookup;
    fs.lookup = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return lookup(...args); };
  } else if (operation === 'access') {
    const access = original as typeof fs.access;
    fs.access = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return access(...args); };
  } else {
    const forget = original as typeof fs.forget;
    fs.forget = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return forget(...args); };
  }
  const calls: string[] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push(context.cwd); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands }), running = execution.run();
  try {
    await started.promise; let acknowledged = false; const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve(); for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.deepEqual(calls, ['/target']); assert.ok(requests > 0); assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const source of ['cd -P /requested; record', 'set -P; pushd /requested; record', 'pushd -n /requested; set -P; popd; record']) for (const point of ['before-directory-check', 'directory-check-started', 'after-directory-check']) test(`directory change reconciles ${point}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/retained'); await symlinkFusePath(fs, '/retained', '/requested');
  const calls: string[] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push(context.cwd); return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands }); let recoveries = 0;
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directoryChecks)[0]!;
    for (const binding of execution.directoryChecks.values()) await binding.check.finished;
    fs.lookup = async () => { throw new Error('Repeated directory lookup'); };
    if (point === 'directory-check-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands }), /Missing directory check recovery/);
    const recovery: DirectoryCheckRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, fs); assert.equal(request.id, id); assert.equal(request.path, '/requested'); return '/retained';
    };
    let restored = DurableExecution.restore(source, snapshot, { fs, commands, ...(point === 'after-directory-check' ? {} : { directoryCheckRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 140 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, directoryChecks: restored.directoryChecks, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(restored.result.exitCode, 0); assert.deepEqual(calls, ['/retained']);
    assert.equal(recoveries, point === 'after-directory-check' ? 0 : 1); assert.equal(restored.directoryChecks.size, 0);
    const state = JSON.parse(restored.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
    assert.deepEqual(state.directoryStack, source.includes('set -P; pushd') ? ['/'] : []);
  } finally { await fs.destroy(); }
});

for (const source of ['cd /target; record', 'pushd /target; record', 'pushd -n /target; popd; record']) for (const cancel of ['before', 'started', 'abort']) test(`directory change cancels ${cancel}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('stop directory check'); let lookups = 0, cancelled = 0, calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-directory-check') { reached = true; break; }
    assert.ok(reached);
    fs.lookup = async (_ino, _name, options) => new Promise((_resolve, reject) => {
      lookups++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
    });
    if (cancel !== 'before') { assert.equal((await execution.step()).kind, 'directory-check-started'); for (let count = 0; count < 200 && !lookups; count++) await Promise.resolve(); }
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else {
      execution.deliverSignal('KILL', '0');
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
      const state = JSON.parse(execution.snapshot()); assert.equal(state.cwd, '/'); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
    }
    assert.equal(lookups, cancel === 'before' ? 0 : 1); assert.equal(cancelled, lookups); assert.equal(calls, 0); assert.equal(execution.directoryChecks.size, 0);
  } finally { await fs.destroy(); }
});

test('logical parent checks retain their traversal cursor at every boundary', async () => {
  const fs = createMemoryFuseFileSystem(); for (const name of ['first', 'second', 'final']) await mkdirFusePath(fs, '/' + name);
  const lookedUp: string[] = [], lookup = fs.lookup.bind(fs); fs.lookup = (...args) => { lookedUp.push(new TextDecoder().decode(args[1])); return lookup(...args); };
  const calls: string[] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push(context.cwd); return { exitCode: 0 }; } }]);
  const source = 'cd /first/../second/../final; record'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(calls, ['/final']); assert.deepEqual(lookedUp, ['first', 'second', 'final']);
  } finally { await fs.destroy(); }
});

for (const point of ['before-directory-check', 'after-directory-check', 'before-directory-change-commit', 'after-directory-change']) test(`directory change rejects malformed progress before restore: ${point}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target');
  const source = 'cd /target', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot();
    for (const mutate of [
      frame => { frame.phase = 'unknown'; },
      frame => { frame.segment++; },
      frame => { frame.parts = ['forged']; },
      frame => { frame.candidate = 999; },
      frame => { frame.status = 9; },
      frame => { frame.status = '0'; },
      frame => { frame.plan.origin = 'relative'; },
      frame => { frame.path = '/forged'; },
      (_frame, state) => { state.pendingOperations++; },
      (_frame, state) => { state.pendingBytes++; },
    ] as ((frame: ReturnType<typeof JSON.parse>, state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state.frames.find((frame: { kind: string }) => frame.kind === 'directory-change'), state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, directoryChecks: execution.directoryChecks }), /Invalid/); assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

for (const invalid of [undefined, 1, 'relative', '/bad\0path', {}, ['/'], new Uint8Array([47])]) test(`directory reconciliation rejects malformed results: ${JSON.stringify(invalid)}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const source = 'cd /target; record', commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-directory-check') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directoryChecks)[0]!;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, directoryCheckRecoveries: new Map([[id, (() => invalid) as unknown as DirectoryCheckRecovery]]) });
    await assert.rejects(restored.run(), /Invalid directory check result/); assert.equal(calls, 0); assert.equal(restored.directoryChecks.size, 0);
  } finally { await fs.destroy(); }
});

test('directory check errors preserve the parent and survive restore without another access', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target'); let checks = 0;
  fs.access = async () => { checks++; throw new FsError('EACCES'); };
  const source = 'cd /target', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'after-directory-check') { reached = true; break; }
    assert.ok(reached); const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); await restored.run();
    assert.equal(restored.result.exitCode, 1); assert.equal(checks, 1); assert.equal(JSON.parse(restored.snapshot()).cwd, '/');
  } finally { await fs.destroy(); }
});

test('pending directory permission checks allow a sibling pipeline stage to finish', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/target');
  const access = fs.access.bind(fs); let checks = 0; fs.access = async (...args) => { checks++; await finish.promise; return access(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([context.cwd, ...context.args]); return { exitCode: 0 }; } }]);
  const source = '{ cd /target; record changed; } | record sibling'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 120; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
      if (checks && calls.length) break;
    }
    assert.equal(checks, 1); assert.deepEqual(calls, [['/', 'sibling']]); finish.resolve(); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.deepEqual(calls, [['/', 'sibling'], ['/target', 'changed']]); assert.equal(JSON.parse(execution.snapshot()).cwd, '/');
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const operation of ['access', 'forget'] as const) test(`cancelled directory check retains late ${operation} cleanup through restore`, async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await mkdirFusePath(fs, '/target');
  const access = fs.access.bind(fs), forget = fs.forget.bind(fs); let checks = 0, releases = 0;
  fs.access = async (ino, mode) => { checks++; if (operation === 'access') await finish.promise; return access(ino, mode); };
  fs.forget = async (...args) => { releases++; if (operation === 'forget') await finish.promise; return forget(...args); };
  const source = 'cd /target', commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'directory-check-started') { reached = true; break; }
    assert.ok(reached); for (let count = 0; count < 200 && !(operation === 'access' ? checks : releases); count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0'); let cancelled = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'directory-check-cancelled') { cancelled = true; break; }
    assert.ok(cancelled); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks }); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(checks, 1); assert.equal(releases, 1);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.cwd, '/'); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const point of ['before-directory-change-commit', 'after-directory-change']) test(`KILL preserves directory publication ordering at ${point}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target'); const source = 'cd /target', commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, env: { PWD: '/' } });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('KILL', '0'); await execution.run();
    const state = JSON.parse(execution.snapshot()); assert.equal(execution.result.exitCode, 137);
    assert.equal(state.cwd, point === 'before-directory-change-commit' ? '/' : '/target'); assert.equal(state.variables.PWD, state.cwd);
  } finally { await fs.destroy(); }
});

for (const started of [false, true]) test(`directory checks reject stale owners before shell error handling, started=${started}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target'); const source = 'cd /target', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-directory-check') { reached = true; break; }
    assert.ok(reached); const prepared = execution.snapshot();
    if (started) {
      assert.equal((await execution.step()).kind, 'directory-check-started'); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).directoryChecks)[0]!;
      assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, directoryChecks: execution.directoryChecks }), /incompatible directory check/);
      assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, directoryChecks: execution.directoryChecks,
        directoryCheckRecoveries: new Map([[id, () => '/target']]) }), /Incompatible directory check recovery/);
      const restored = DurableExecution.restore(source, snapshot, { fs, commands, directoryChecks: execution.directoryChecks });
      assert.throws(() => execution.snapshot(), /transferred/); await restored.run(); assert.equal(restored.result.exitCode, 0);
    } else {
      const restored = DurableExecution.restore(source, prepared, { fs, commands, directoryChecks: execution.directoryChecks });
      assert.equal((await execution.step()).kind, 'directory-check-started'); await assert.rejects(restored.step(), /Directory check was transferred/);
      await execution.run(); assert.equal(execution.result.exitCode, 0);
    }
  } finally { await fs.destroy(); }
});

for (const limits of [{ maxPendingBytes: 6 }, { maxPendingBytes: 7 }, { maxPendingOperations: 0 }]) test(`directory checks enforce pending budgets: ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target'); let checks = 0;
  const access = fs.access.bind(fs); fs.access = (...args) => { checks++; return access(...args); };
  const execution = new DurableExecution('cd /target', { fs, commands: new CommandRegistry(), limits });
  try {
    await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(checks, limits.maxPendingBytes === 7 ? 1 : 0); assert.equal(execution.directoryChecks.size, 0);
  } finally { await fs.destroy(); }
});

test('directory reference cleanup remains fatal when permission checking also fails', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/target');
  const forget = fs.forget.bind(fs), cleanup = new Error('directory reference cleanup failed'); let releases = 0;
  fs.access = async () => { throw new FsError('EACCES'); };
  fs.forget = async (...args) => { releases++; await forget(...args); throw cleanup; };
  const execution = new DurableExecution('cd /target', { fs, commands: new CommandRegistry() });
  try { await assert.rejects(execution.run(), error => error === cleanup); assert.equal(releases, 1); assert.equal(execution.directoryChecks.size, 0); }
  finally { fs.forget = forget; await fs.destroy(); }
});
