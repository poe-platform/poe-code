import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, symlinkFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type DescriptorResolutionRecovery } from './index.js';

for (const source of [': > /target; record', 'source /input; record']) for (const operation of ['lookup', 'forget'] as const) test(`descriptor resolution acknowledges pause during ${operation}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode(':')); await writeFuseFile(fs, '/target', new Uint8Array());
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let requests = 0, calls = 0;
  if (operation === 'lookup') {
    const lookup = fs.lookup.bind(fs);
    fs.lookup = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return lookup(...args); };
  } else {
    const forget = fs.forget.bind(fs);
    fs.forget = async (...args) => { if (++requests === 1) { started.resolve(); await finish.promise; } return forget(...args); };
  }
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands }), running = execution.run();
  try {
    await started.promise; let acknowledged = false; const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve(); for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.equal(calls, 1); assert.ok(requests > 0); assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const point of ['before-descriptor-resolution', 'descriptor-resolution-started', 'after-descriptor-resolution']) for (const source of [': > /alias; record', 'source /alias; record']) test(`descriptor resolution reconciles ${point}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), canonical = source.startsWith('source') ? '/dev/stdin' : '/dev/stdout'; await symlinkFusePath(fs, canonical, '/alias');
  let calls = 0, recoveries = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === point) { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).descriptorResolutions)[0]!;
    for (const binding of execution.descriptorResolutions.values()) await binding.resolution.finished;
    fs.lookup = async () => { throw new Error('Repeated resolution'); };
    if (point === 'descriptor-resolution-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands }), /Missing descriptor resolution recovery/);
    const recovery: DescriptorResolutionRecovery = (context, request) => {
      recoveries++; assert.equal(context.fs, fs); assert.equal(request.id, id); assert.equal(request.path, '/alias'); assert.equal(request.exclusive, false); return canonical;
    };
    let restored = DurableExecution.restore(source, snapshot, { fs, commands,
      ...(point === 'after-descriptor-resolution' ? {} : { descriptorResolutionRecoveries: new Map([[id, recovery]]) }) });
    for (let count = 0; count < 140 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, descriptorResolutions: restored.descriptorResolutions, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(restored.result.exitCode, 0); assert.equal(calls, 1);
    assert.equal(recoveries, point === 'after-descriptor-resolution' ? 0 : 1);
    assert.equal(restored.descriptorResolutions.size, 0); assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0); assert.equal(JSON.parse(restored.snapshot()).pendingBytes, 0);
  } finally { await fs.destroy(); }
});

for (const source of [': > /target; record', 'source /input; record']) for (const cancel of ['before', 'started', 'abort']) test(`descriptor resolution cancels ${cancel}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('stop descriptor resolution'); let lookups = 0, cancelled = 0, calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-descriptor-resolution') { reached = true; break; }
    assert.ok(reached);
    fs.lookup = async (_ino, _name, options) => new Promise((_resolve, reject) => {
      lookups++; options!.signal!.addEventListener('abort', () => { cancelled++; reject(options!.signal!.reason); }, { once: true });
    });
    if (cancel !== 'before') { assert.equal((await execution.step()).kind, 'descriptor-resolution-started'); for (let count = 0; count < 200 && !lookups; count++) await Promise.resolve(); }
    if (cancel === 'abort') { controller.abort(reason); await assert.rejects(execution.run(), error => error === reason); }
    else {
      execution.deliverSignal('KILL', '0');
      for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
      assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0); assert.equal(JSON.parse(execution.snapshot()).pendingBytes, 0);
    }
    assert.equal(lookups, cancel === 'before' ? 0 : 1); assert.equal(cancelled, lookups); assert.equal(calls, 0); assert.equal(execution.descriptorResolutions.size, 0);
  } finally { await fs.destroy(); }
});

for (const source of [': > /alias', 'source /alias']) test(`descriptor resolution validates receipt and frame ownership: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(); await symlinkFusePath(fs, source.startsWith('source') ? '/dev/stdin' : '/dev/stdout', '/alias');
  const commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'after-descriptor-resolution') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).descriptorResolutions)[0]!;
    for (const mutate of [
      state => { state.descriptorResolutions[id].path = '/forged'; },
      state => { state.descriptorResolutions[id].exclusive = true; },
      state => { state.descriptorResolutions[id].value = 'relative'; },
      state => { state.descriptorResolutions[id].value = '/bad\0path'; },
      state => { state.descriptorResolutions[id].error = { message: 'forged' }; },
      state => { state.descriptorResolutions[id].phase = 'started'; },
      state => { state.descriptorResolutions[id].cancelled = 1; },
      state => { state.pendingOperations--; },
      state => { state.pendingBytes--; },
      state => { state.frames.find((frame: { descriptorResolution?: string }) => frame.descriptorResolution).descriptorResolution = 'forged'; },
      state => { state.descriptorResolutions.extra = { ...state.descriptorResolutions[id] }; },
    ] as ((state: ReturnType<typeof JSON.parse>) => void)[]) {
      const state = JSON.parse(snapshot); mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid/); assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run(); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('descriptor resolution transfers live authority and rejects stale receipts', async () => {
  const fs = createMemoryFuseFileSystem(), source = ': > /target', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-descriptor-resolution') { reached = true; break; }
    assert.ok(reached); const prepared = execution.snapshot();
    assert.equal((await execution.step()).kind, 'descriptor-resolution-started'); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).descriptorResolutions)[0]!;
    assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, descriptorResolutions: execution.descriptorResolutions }), /incompatible descriptor resolution/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, descriptorResolutions: execution.descriptorResolutions,
      descriptorResolutionRecoveries: new Map([[id, () => '/target']]) }), /Incompatible descriptor resolution recovery/);
    assert.equal(execution.snapshot(), snapshot);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, descriptorResolutions: execution.descriptorResolutions });
    assert.throws(() => execution.snapshot(), /transferred/); await restored.run(); assert.equal(restored.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

for (const invalid of [undefined, 1, 'relative', '/bad\0path', {}, ['/'], new Uint16Array([47])]) test(`descriptor reconciliation rejects malformed paths: ${JSON.stringify(invalid)}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const source = ': > /target; record', commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]), execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-descriptor-resolution') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).descriptorResolutions)[0]!;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, descriptorResolutionRecoveries: new Map([[id, (() => invalid) as unknown as DescriptorResolutionRecovery]]) });
    await assert.rejects(restored.run(), /Invalid descriptor resolution result/); assert.equal(calls, 0); assert.equal(restored.descriptorResolutions.size, 0);
  } finally { await fs.destroy(); }
});

for (const maxPendingBytes of [6, 7]) test(`descriptor resolution charges request and canonical result bytes: ${maxPendingBytes}`, async () => {
  const fs = createMemoryFuseFileSystem(); let lookups = 0; const lookup = fs.lookup.bind(fs); fs.lookup = (...args) => { lookups++; return lookup(...args); };
  const execution = new DurableExecution(': > /target', { fs, commands: new CommandRegistry(), limits: { maxPendingBytes } });
  try {
    await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(lookups, maxPendingBytes === 6 ? 0 : 1); assert.equal(execution.descriptorResolutions.size, 0);
  } finally { await fs.destroy(); }
});

test('descriptor resolution retains raw path bytes in detached recovery', async () => {
  const fs = createMemoryFuseFileSystem(), source = Uint8Array.from([...new TextEncoder().encode(': > /'), 255]), commands = new CommandRegistry();
  await writeFuseFile(fs, '/raw', Uint8Array.of(1)); const lookup = fs.lookup.bind(fs); let rawLookups = 0;
  fs.lookup = (parent, name, options) => {
    if (name.length === 1 && name[0] === 255) { rawLookups++; return lookup(parent, new TextEncoder().encode('raw'), options); }
    return lookup(parent, name, options);
  };
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-descriptor-resolution') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot(), id = Object.keys(JSON.parse(snapshot).descriptorResolutions)[0]!;
    let recovered = 0;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, descriptorResolutionRecoveries: new Map([[id, (_context, request) => {
      recovered++; assert.deepEqual(request.path, Uint8Array.of(47, 255)); return Uint8Array.of(47, 255);
    }]]) });
    let accepted = false;
    for (let count = 0; count < 100; count++) if ((await restored.step()).kind === 'after-descriptor-resolution') { accepted = true; break; }
    assert.ok(accepted); assert.deepEqual(JSON.parse(restored.snapshot()).descriptorResolutions[id].value, [47, 255]);
    const finished = DurableExecution.restore(source, restored.snapshot(), { fs, commands }); await finished.run();
    assert.equal(finished.result.exitCode, 0, new TextDecoder().decode(finished.result.stderr)); assert.equal(recovered, 1);
    assert.equal(rawLookups, 1);
  } finally { await fs.destroy(); }
});

test('descriptor resolution retains ordinary errors without repeating lookup', async () => {
  const fs = createMemoryFuseFileSystem(), source = ': > /denied', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands }); let lookups = 0;
  fs.lookup = async () => { lookups++; throw new FsError('EACCES'); };
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'after-descriptor-resolution') { reached = true; break; }
    assert.ok(reached); const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); await restored.run();
    assert.equal(restored.result.exitCode, 1); assert.equal(lookups, 1); assert.match(new TextDecoder().decode(restored.result.stderr), /permission denied/);
  } finally { await fs.destroy(); }
});

test('pending descriptor resolution lets its sibling pipeline stage finish', async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(), lookup = fs.lookup.bind(fs); let lookups = 0;
  fs.lookup = async (...args) => { if (++lookups === 1) await finish.promise; return lookup(...args); };
  const calls: string[][] = [], commands = new CommandRegistry([{ name: 'record', execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = ': > /target | record sibling'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 120; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, descriptorResolutions: execution.descriptorResolutions, invocations: execution.invocations });
      if (lookups && calls.length) break;
    }
    assert.equal(lookups, 1); assert.deepEqual(calls, [['sibling']]); assert.equal(execution.descriptorResolutions.size, 1);
    finish.resolve(); await execution.run(); assert.equal(execution.result.exitCode, 0); assert.equal(execution.descriptorResolutions.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

for (const source of [': > /target; record', 'source /target; record']) test(`cancelled descriptor resolution retains late cleanup: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/target', new Uint8Array());
  const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs); let lookups = 0, releases = 0, calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]); let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-descriptor-resolution') { reached = true; break; }
    assert.ok(reached);
    fs.lookup = async (ino, name) => { lookups++; await finish.promise; return lookup(ino, name); };
    fs.forget = async (...args) => { releases++; return forget(...args); };
    assert.equal((await execution.step()).kind, 'descriptor-resolution-started');
    for (let count = 0; count < 200 && !lookups; count++) await Promise.resolve(); assert.equal(lookups, 1);
    execution.deliverSignal('KILL', '0'); let cancelled = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'descriptor-resolution-cancelled') { cancelled = true; break; }
    assert.ok(cancelled); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, descriptorResolutions: execution.descriptorResolutions }); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(lookups, 1); assert.equal(releases, 1); assert.equal(calls, 0);
    assert.equal(execution.descriptorResolutions.size, 0); assert.equal(JSON.parse(execution.snapshot()).pendingOperations, 0); assert.equal(JSON.parse(execution.snapshot()).pendingBytes, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('descriptor resolution cleanup failures remain fatal without repeating release', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/target', new Uint8Array());
  const forget = fs.forget.bind(fs), reason = new FsError('EACCES'); let releases = 0;
  fs.forget = async (...args) => { releases++; await forget(...args); throw reason; };
  const execution = new DurableExecution(': > /target', { fs, commands: new CommandRegistry() });
  try { await assert.rejects(execution.run(), error => error === reason); assert.equal(releases, 1); assert.equal(execution.descriptorResolutions.size, 0); }
  finally { fs.forget = forget; await fs.destroy(); }
});

for (const source of [': > /target', 'source /target']) test(`prepared descriptor resolution forks reject another owner: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  await writeFuseFile(fs, '/target', new TextEncoder().encode(':'));
  try {
    let reached = false;
    for (let count = 0; count < 120; count++) if ((await execution.step()).kind === 'before-descriptor-resolution') { reached = true; break; }
    assert.ok(reached); const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, descriptorResolutions: execution.descriptorResolutions });
    assert.equal((await execution.step()).kind, 'descriptor-resolution-started');
    await assert.rejects(restored.step(), /Descriptor resolution was transferred/); await execution.run(); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('descriptor resolution cannot dispatch with an exhausted operation budget', async () => {
  const fs = createMemoryFuseFileSystem(); let lookups = 0;
  fs.lookup = async () => { lookups++; throw new Error('Unadmitted lookup'); };
  const execution = new DurableExecution(': > /target', { fs, commands: new CommandRegistry(), limits: { maxPendingOperations: 0 } });
  try { await assert.rejects(execution.run(), /Pending command IO limit/); assert.equal(lookups, 0); }
  finally { await fs.destroy(); }
});
