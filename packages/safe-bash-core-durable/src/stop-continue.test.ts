import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const trap of ['', 'trap "record caught" STOP;', 'trap "" STOP;']) test('STOP freezes dispatch across restore and CONT resumes it: ' + trap, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(String(context.args[0])); return { exitCode: 0 }; } }]);
  const source = trap + 'record ready; record after';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[1] === 'ready') break;
    }
    execution.deliverSignal('STOP');
    const stopped = await execution.step(); assert.equal(stopped.kind, 'signal');
    if (stopped.kind === 'signal') assert.equal(stopped.action, 'stop');
    const saved = execution.snapshot();
    execution = DurableExecution.restore(source, saved, { fs, commands, signal: controller.signal });
    let advanced = false;
    const pending = execution.step().then(event => { advanced = true; return event; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(advanced, false); assert.deepEqual(rows, []);
    execution.deliverSignal('CONT');
    const continued = await pending; assert.equal(continued.kind, 'signal');
    if (continued.kind === 'signal') assert.equal(continued.action, 'continue');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await execution.run(); assert.deepEqual(rows, ['ready', 'after']); assert.equal(execution.result.exitCode, 0);
  } finally { controller.abort(); await fs.destroy(); }
});

test('KILL wakes a stopped task while ordinary termination stays pending', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(':', { fs, commands });
  try {
    execution.deliverSignal('STOP'); await execution.step(); execution.deliverSignal('TERM');
    execution = DurableExecution.restore(':', execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    execution.deliverSignal('KILL'); await execution.run(); assert.equal(execution.result.exitCode, 137);
    DurableExecution.restore(':', execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  } finally { await fs.destroy(); }
});

test('CONT cancels an undelivered STOP and preserves its caught handler', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push(String(context.args[0])); return { exitCode: 0 }; } }]);
  const source = 'trap "record continued" CONT; record ready';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step(); if (event.kind === 'before-dispatch' && event.args[1] === 'ready') break;
    }
    execution.deliverSignal('STOP'); execution.deliverSignal('CONT');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await execution.run(); assert.deepEqual(rows, ['continued', 'ready']);
  } finally { await fs.destroy(); }
});

test('stopped snapshots reject invalid state and an inconsistent CONT queue', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(':', { fs, commands });
  try {
    execution.deliverSignal('STOP'); await execution.step();
    const saved = JSON.parse(execution.snapshot()) as Snapshot;
    for (const stopped of ['TERM', true, 19]) {
      const invalid = structuredClone(saved); Object.assign(invalid, { stopped });
      assert.throws(() => DurableExecution.restore(':', JSON.stringify(invalid), { fs, commands }), /Invalid/);
    }
    const invalid = structuredClone(saved); invalid.signals.push('CONT');
    assert.throws(() => DurableExecution.restore(':', JSON.stringify(invalid), { fs, commands }), /Invalid/);
    execution.deliverSignal('CONT'); await execution.run();
  } finally { await fs.destroy(); }
});

for (const signal of ['STOP', 'TSTP', 'TTIN', 'TTOU'] as const) test('a stopped invocation keeps its completed result parked until CONT: ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), release = Promise.withResolvers<void>();
  let calls = 0, records = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { calls++; await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: () => { records++; return { exitCode: 0 }; } },
  ]);
  const source = 'gate; record "$?"';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    while ((await execution.step()).kind !== 'command-started') { /* Start the owned invocation. */ }
    execution.deliverSignal(signal); assert.equal((await execution.step()).kind, 'signal');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    release.resolve(); let advanced = false;
    const pending = execution.step().then(event => { advanced = true; return event; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(advanced, false); assert.equal(calls, 1); assert.equal(records, 0);
    execution.deliverSignal('CONT'); await pending;
    await execution.run(); assert.equal(calls, 1); assert.equal(records, 1);
  } finally { controller.abort(); release.resolve(); await fs.destroy(); }
});

for (const signal of ['STOP', 'TSTP', 'TTIN', 'TTOU'] as const) test('owned pipeline cancellation releases a stopped stage: ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), stops: (() => void)[] = [];
  let calls = 0, aborts = 0, stopped = false;
  const commands = new CommandRegistry([{ name: 'gate', execute: async context => {
    calls++; const release = Promise.withResolvers<void>(); stops.push(release.resolve);
    context.signal!.addEventListener('abort', () => { aborts++; release.resolve(); }, { once: true });
    await release.promise; return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('gate | gate', { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (!stopped && event.kind === 'command-started' && calls === 2) { execution.deliverSignal(signal, event.task); stopped = true; }
    if (event.kind === 'signal' && event.signal === signal) execution.deliverSignal('TERM', '0');
  } });
  const settled = running.catch(() => undefined);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(stopped, true); assert.equal(execution.executionState, 'finished'); await running;
    assert.equal(execution.result.exitCode, 143); assert.equal(calls, 2); assert.equal(aborts, 2);
    DurableExecution.restore('gate | gate', execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
  } finally { controller.abort(); for (const stop of stops) stop(); await settled; await fs.destroy(); }
});

for (const signal of ['STOP', 'TSTP', 'TTIN', 'TTOU'] as const) test('stop signals retain bounded pipeline output through recovery: ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, requested = false, stopped = false;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'missing |& copy';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!requested && event.kind === 'before-shell-write') { execution.deliverSignal(signal, event.task); requested = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'signal' && event.signal === signal) {
        stopped = true;
        const saved = JSON.parse(execution.snapshot()) as Snapshot, task = saved.tasks[event.task!]!;
        assert.equal(task.stopped, signal); assert.ok(task.writes.length); assert.ok(saved.pendingBytes > 0);
        assert.equal(execution.result.stdout.length, 0); execution.deliverSignal('CONT', event.task);
      }
    }
    assert.equal(stopped, true); assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'missing: command not found\n');
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
