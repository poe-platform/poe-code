import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError, openFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileBinding, type FileCloseRecovery } from './index.js';

for (const source of [': > /target; record', 'source /input; record', 'exec 3> /target; exec 3>&-; record']) for (const operation of ['release', 'forget'] as const) test(`file close acknowledges pause during ${operation}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode(':'));
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands }); let reached = false;
  for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-close') { reached = true; break; }
  assert.ok(reached);
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let callsToBackend = 0;
  if (operation === 'release') {
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { callsToBackend++; started.resolve(); await finish.promise; return release(...args); };
  } else {
    const forget = fs.forget.bind(fs);
    fs.forget = async (...args) => { callsToBackend++; started.resolve(); await finish.promise; return forget(...args); };
  }
  const running = execution.run();
  try {
    await started.promise; let acknowledged = false; const pausing = execution.pause().then(() => { acknowledged = true; });
    for (let count = 0; count < 100; count++) await Promise.resolve();
    const pausedWhilePending = acknowledged, callsWhilePending = calls; if (!acknowledged) finish.resolve(); await pausing;
    const snapshot = execution.snapshot(); finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); execution.resume(); await running;
    assert.equal(callsWhilePending, 0); assert.equal(calls, 1); assert.ok(callsToBackend > 0); assert.equal(execution.files.size, 0); assert.equal(pausedWhilePending, true);
  } finally { finish.resolve(); if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const source of [': > /target; record', 'source /input; record']) for (const point of ['before-close', 'file-close-started', 'after-file-close']) test(`file close reconciles ${point}: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode(':'));
  let calls = 0, recoveries = 0, releases = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let id: string | undefined;
    for (let count = 0; count < 100; count++) { const event = await execution.step(); if (event.kind === point && 'binding' in event) { id = event.binding; break; } }
    assert.ok(id); const snapshot = execution.snapshot();
    for (const binding of execution.files.values()) await binding.file.release();
    const files = new Map<string, FileBinding>(), fileCloseRecoveries = new Map<string, FileCloseRecovery>();
    if (point !== 'after-file-close') {
      await writeFuseFile(recoveredFs, '/retained', new TextEncoder().encode(':'));
      const file = await openFuseFile(recoveredFs, '/retained', { flag: 'r' });
      const binding: FileBinding = { fs: recoveredFs, file: { ...file, release: async () => { throw new Error('Unexpected repeated file release'); } } };
      files.set(id, binding);
      fileCloseRecoveries.set(id, async (context, request) => { recoveries++; assert.equal(context, binding); assert.equal(request.id, id); releases++; await file.release(); });
      if (point === 'file-close-started') assert.throws(() => DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files }), /Missing file close recovery/);
    }
    recoveredFs.open = async () => { throw new Error('Unexpected reopened file'); };
    let restored = DurableExecution.restore(source, snapshot, { fs: recoveredFs, commands, files, fileCloseRecoveries });
    for (let count = 0; count < 140 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs: recoveredFs, commands, files: restored.files, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(calls, 1); assert.equal(recoveries, point === 'after-file-close' ? 0 : 1); assert.equal(releases, recoveries);
    assert.equal(restored.files.size, 0); assert.equal(JSON.parse(restored.snapshot()).pendingOperations, 0); assert.equal(JSON.parse(restored.snapshot()).pendingBytes, 0);
  } finally { await fs.destroy(); await recoveredFs.destroy(); }
});

for (const reason of [new FsError('EACCES'), new Error('release failed')]) test(`file close failures are fatal and never repeat release: ${reason.message}`, async () => {
  const fs = createMemoryFuseFileSystem(); const release = fs.release.bind(fs); let releases = 0, calls = 0;
  fs.release = async (...args) => { releases++; await release(...args); throw reason; };
  const execution = new DurableExecution(': > /target; record', { fs, commands: new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]) });
  try {
    await assert.rejects(execution.run(), error => error === reason); await assert.rejects(execution.step(), error => error === reason);
    assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('file close validation rejects malformed receipts and active descriptor closure', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = ': > /target', execution = new DurableExecution(source, { fs, commands });
  try {
    let id: string | undefined;
    for (let count = 0; count < 100; count++) { const event = await execution.step(); if (event.kind === 'after-redirection') { id = Object.keys(JSON.parse(execution.snapshot()).descriptions).find(key => execution.files.has(key)); break; } }
    assert.ok(id); const active = JSON.parse(execution.snapshot()); active.descriptions[id].close = 'done';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(active), { fs, commands }), /Invalid/);
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'after-file-close') { reached = true; break; }
    assert.ok(reached); const snapshot = execution.snapshot();
    for (const value of [true, [], 'invalid']) {
      const state = JSON.parse(snapshot); state.descriptions[id].close = value;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid/); assert.equal(execution.snapshot(), snapshot);
    }
    await execution.run();
  } finally { await fs.destroy(); }
});

test('retained file release completes before the next shell command', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(); let calls = 0;
  const release = fs.release.bind(fs); fs.release = async (...args) => { started.resolve(); await finish.promise; return release(...args); };
  const execution = new DurableExecution('exec 3> /target; exec 3>&-; record', { fs, commands: new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]) });
  const running = execution.run();
  try {
    await started.promise; for (let count = 0; count < 1000; count++) await Promise.resolve();
    const callsWhilePending = calls; finish.resolve(); await running;
    assert.equal(callsWhilePending, 0); assert.equal(calls, 1);
  } finally { finish.resolve(); await running; await fs.destroy(); }
});

test('live file close rejects stale snapshots and duplicate recovery before transfer', async () => {
  const fs = createMemoryFuseFileSystem(), source = ': > /target', commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    let id: string | undefined;
    for (let count = 0; count < 100; count++) { const event = await execution.step(); if (event.kind === 'before-close') { id = event.binding; break; } }
    assert.ok(id); const prepared = execution.snapshot(); assert.equal((await execution.step()).kind, 'file-close-started'); const snapshot = execution.snapshot();
    assert.throws(() => DurableExecution.restore(source, prepared, { fs, commands, files: execution.files }), /Incompatible file close/);
    assert.throws(() => DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files, fileCloseRecoveries: new Map([[id, () => {}]]) }), /Incompatible file close recovery/);
    assert.equal(execution.snapshot(), snapshot);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, files: execution.files }); assert.throws(() => execution.snapshot(), /transferred/);
    await restored.run(); assert.equal(restored.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const source of [': > /target; record', 'source /input; record']) test(`KILL retains a pending file release through restore: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), finish = Promise.withResolvers<void>(); await writeFuseFile(fs, '/input', new TextEncoder().encode(':'));
  let calls = 0, releases = 0;
  const release = fs.release.bind(fs); fs.release = async (...args) => { releases++; await finish.promise; return release(...args); };
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'file-close-started') { reached = true; break; }
    assert.ok(reached); execution.deliverSignal('KILL', '0');
    const event = await execution.step(); assert.equal(event.kind, 'signal');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files }); finish.resolve();
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137); assert.equal(releases, 1); assert.equal(calls, 0); assert.equal(execution.files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('a pending stage file release lets its sibling pipeline command finish', async () => {
  const fs = createMemoryFuseFileSystem(), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const release = fs.release.bind(fs); fs.release = async (...args) => { started.resolve(); await finish.promise; return release(...args); };
  let calls = 0; const commands = new CommandRegistry([{ name: 'record', execute: async () => { await started.promise; calls++; return { exitCode: 0 }; } }]);
  const source = ': > /target | record'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 160 && !calls; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, invocations: execution.invocations });
    }
    assert.equal(calls, 1); finish.resolve(); await execution.run(); assert.equal(execution.files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test('file close rejects invalid reconciliation before the next command', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const source = ': > /target; record', commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let id: string | undefined;
    for (let count = 0; count < 100; count++) { const event = await execution.step(); if (event.kind === 'before-close') { id = event.binding; break; } }
    assert.ok(id);
    const recovery = (async (binding: FileBinding) => { await binding.file.release(); return 'closed'; }) as unknown as FileCloseRecovery;
    const restored = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileCloseRecoveries: new Map([[id, recovery]]) });
    await assert.rejects(restored.run(), /Invalid file close result/); assert.equal(calls, 0); assert.equal(restored.files.size, 0);
  } finally { await fs.destroy(); }
});
