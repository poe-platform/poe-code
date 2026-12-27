import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type PredicateCheckRecovery } from './index.js';

for (const operation of ['lookup', 'access', 'getattr', 'forget'] as const) test(`filesystem predicates acknowledge pause during ${operation}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/target', new Uint8Array());
  const source = operation === 'getattr' ? 'exec 3</target; [[ -f /dev/fd/3 ]]; record' : operation === 'access' ? '[[ -r /target ]]; record' : '[[ -e /target ]]; record';
  let calls = 0; const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands }), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let requests = 0;
  let reached = false;
  for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-conditional-test') { reached = true; break; }
  assert.ok(reached);
  if (operation === 'lookup') {
    const lookup = fs.lookup.bind(fs); fs.lookup = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return lookup(...args); };
  } else if (operation === 'access') {
    const access = fs.access.bind(fs); fs.access = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return access(...args); };
  } else if (operation === 'getattr') {
    const getattr = fs.getattr.bind(fs); fs.getattr = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return getattr(...args); };
  } else {
    const forget = fs.forget.bind(fs); fs.forget = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return forget(...args); };
  }
  const running = execution.run();
  try {
    await started.promise; let acknowledged = false; const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve(); for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.equal(calls, 1); assert.ok(requests > 0); assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const point of ['before-predicate-check', 'predicate-check-started', 'after-predicate-check']) for (const status of [0, 1] as const) test(`filesystem predicates reconcile ${point}, status=${status}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/target', new Uint8Array());
  if (status) fs.access = async () => { throw new FsError('EACCES'); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = '[[ -r /target ]] && record yes || record no', execution = new DurableExecution(source, { fs, commands }); let recoveries = 0;
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).predicateChecks)[0]!;
    for (const binding of execution.predicateChecks.values()) await binding.check.finished;
    fs.lookup = async () => { throw new Error('Repeated predicate lookup'); };
    if (point === 'predicate-check-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands }), /Missing predicate check recovery/);
    const recovery: PredicateCheckRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, fs); assert.equal(request.id, id); assert.equal(request.operator, '-r'); assert.equal(request.cwd, '/'); assert.deepEqual(request.operands, ['/target']); return status;
    };
    let restored = DurableExecution.restore(source, snapshot, { fs, commands, ...(point === 'after-predicate-check' ? {} : { predicateCheckRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 120 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, predicateChecks: restored.predicateChecks, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(restored.result.exitCode, 0); assert.deepEqual(calls, [[status ? 'no' : 'yes']]);
    assert.equal(recoveries, point === 'after-predicate-check' ? 0 : 1); assert.equal(restored.predicateChecks.size, 0);
    const state = JSON.parse(restored.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
  } finally { await fs.destroy(); }
});

for (const cancel of ['before', 'started', 'abort']) test(`filesystem predicates cancel at ${cancel}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('stop filesystem predicate'); let lookups = 0, cancelled = 0, calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = '[[ -e /target ]]; record'; let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-predicate-check') { reached = true; break; }
    assert.ok(reached);
    fs.lookup = async (_ino, _name, options) => new Promise((_resolve, reject) => {
      lookups++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
    });
    if (cancel !== 'before') { assert.equal((await execution.step()).kind, 'predicate-check-started'); for (let count = 0; count < 200 && !lookups; count++) await Promise.resolve(); }
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else {
      execution.deliverSignal('KILL', '0');
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, predicateChecks: execution.predicateChecks });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
      const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
    }
    assert.equal(lookups, cancel === 'before' ? 0 : 1); assert.equal(cancelled, lookups); assert.equal(calls, 0); assert.equal(execution.predicateChecks.size, 0);
  } finally { await fs.destroy(); }
});

for (const invalid of [undefined, 2, '0', true, null, {}]) test(`predicate reconciliation rejects invalid results: ${JSON.stringify(invalid)}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const source = '[[ -e /target ]]; record', commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-predicate-check') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).predicateChecks)[0]!;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, predicateCheckRecoveries: new Map([[id, (() => invalid) as unknown as PredicateCheckRecovery]]) });
    await assert.rejects(restored.run(), /Invalid predicate check result/); assert.equal(calls, 0); assert.equal(restored.predicateChecks.size, 0);
  } finally { await fs.destroy(); }
});

for (const point of ['before-predicate-check', 'after-predicate-check']) test(`predicate snapshot validation checks authority and request ownership at ${point}`, async () => {
  const fs = createMemoryFuseFileSystem(), source = '[[ -e /target ]]', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).predicateChecks)[0]!;
    for (const mutate of [
      state => { state.predicateChecks[id].operator = '-r'; },
      state => { state.predicateChecks[id].operands = ['/forged']; },
      state => { state.predicateChecks[id].cwd = '/forged'; },
      state => { state.predicateChecks[id].cancelled = 1; },
      state => { state.predicateChecks[id].result = true; },
      state => { state.predicateChecks[id].phase = 'started'; state.predicateChecks[id].result = 0; },
      state => { state.frames.find((frame: { kind: string }) => frame.kind === 'conditional').predicate = 'forged'; },
      state => { state.pendingBytes--; },
      state => { state.pendingOperations--; },
      state => { state.predicateChecks.extra = { ...state.predicateChecks[id] }; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid/); assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('raw predicate operands survive detached reconciliation without decoding', async () => {
  const fs = createMemoryFuseFileSystem(), source = Uint8Array.from([...new TextEncoder().encode('[[ -e /'), 255, ...new TextEncoder().encode(' ]]')]), commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-predicate-check') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).predicateChecks)[0]!;
    let checks = 0;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, predicateCheckRecoveries: new Map([[id, (_context, request) => {
      checks++; assert.deepEqual(request.operands, [Uint8Array.of(47, 255)]); return 0;
    }]]) });
    await restored.run(); assert.equal(restored.result.exitCode, 0); assert.equal(checks, 1);
  } finally { await fs.destroy(); }
});

test('pending filesystem predicates permit sibling pipeline progress', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/target', new Uint8Array());
  const access = fs.access.bind(fs); let checks = 0; fs.access = async (...args) => { checks++; await finish.promise; return access(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = '{ [[ -r /target ]] && record checked; } | record sibling'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 120; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, predicateChecks: execution.predicateChecks, invocations: execution.invocations });
      if (checks && calls.length) break;
    }
    assert.equal(checks, 1); assert.deepEqual(calls, [['sibling']]); finish.resolve(); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.deepEqual(calls, [['sibling'], ['checked']]);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const operation of ['access', 'forget'] as const) test(`cancelled filesystem predicates retain late ${operation} cleanup`, async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/target', new Uint8Array());
  const access = fs.access.bind(fs), forget = fs.forget.bind(fs); let checks = 0, releases = 0;
  fs.access = async (ino, mode) => { checks++; if (operation === 'access') await finish.promise; return access(ino, mode); };
  fs.forget = async (...args) => { releases++; if (operation === 'forget') await finish.promise; return forget(...args); };
  const source = '[[ -r /target ]]', commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'predicate-check-started') { reached = true; break; }
    assert.ok(reached); for (let count = 0; count < 200 && !(operation === 'access' ? checks : releases); count++) await Promise.resolve();
    execution.deliverSignal('KILL', '0'); let cancelled = false;
    for (let count = 0; count < 80; count++) if ((await execution.step()).kind === 'predicate-check-cancelled') { cancelled = true; break; }
    assert.ok(cancelled); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, predicateChecks: execution.predicateChecks }); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, predicateChecks: execution.predicateChecks });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(checks, 1); assert.equal(releases, 1);
    const state = JSON.parse(execution.snapshot()); assert.equal(state.pendingOperations, 0); assert.equal(state.pendingBytes, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('live inode comparisons follow transferred descriptor authority after a held pathname lookup', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/target', new Uint8Array());
  const source = 'exec 3</target; [[ /target -ef /dev/fd/3 ]]', commands = new CommandRegistry(); let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 160; count++) if ((await execution.step()).kind === 'before-predicate-check') { reached = true; break; }
    assert.ok(reached); const lookup = fs.lookup.bind(fs); let lookups = 0;
    fs.lookup = async (...args) => { lookups++; await finish.promise; return lookup(...args); };
    assert.equal((await execution.step()).kind, 'predicate-check-started');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, predicateChecks: execution.predicateChecks, files: execution.files }); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, predicateChecks: execution.predicateChecks, files: execution.files });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(lookups, 1); assert.equal(execution.files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const started of [false, true]) test(`filesystem predicates reject stale owners, started=${started}`, async () => {
  const fs = createMemoryFuseFileSystem(), source = '[[ -e /target ]]', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-predicate-check') { reached = true; break; }
    assert.ok(reached); const prepared = execution.snapshot();
    if (started) {
      assert.equal((await execution.step()).kind, 'predicate-check-started'); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).predicateChecks)[0]!;
      assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, predicateChecks: execution.predicateChecks }), /incompatible predicate check/);
      assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, predicateChecks: execution.predicateChecks,
        predicateCheckRecoveries: new Map([[id, () => 0]]) }), /Incompatible predicate check recovery/);
      const restored = DurableExecution.restore(source, snapshot, { fs, commands, predicateChecks: execution.predicateChecks });
      assert.throws(() => execution.snapshot(), /transferred/); await restored.run(); assert.equal(restored.result.exitCode, 1);
    } else {
      const restored = DurableExecution.restore(source, prepared, { fs, commands, predicateChecks: execution.predicateChecks });
      assert.equal((await execution.step()).kind, 'predicate-check-started'); await assert.rejects(restored.step(), /Predicate check was transferred/);
      await execution.run(); assert.equal(execution.result.exitCode, 1);
    }
  } finally { await fs.destroy(); }
});

for (const limits of [{ maxPendingBytes: 7 }, { maxPendingOperations: 0 }]) test(`filesystem predicates enforce pending budgets: ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem(); let lookups = 0; fs.lookup = async () => { lookups++; throw new Error('Unadmitted predicate'); };
  const execution = new DurableExecution('[[ -e /target ]]', { fs, commands: new CommandRegistry(), limits });
  try { await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(lookups, 0); assert.equal(execution.predicateChecks.size, 0); }
  finally { await fs.destroy(); }
});
