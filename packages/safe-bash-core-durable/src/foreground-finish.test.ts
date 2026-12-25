import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('run settles after background output drains, preserving the foreground exit status', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let effects = 0, settled = false, finished = 0;
  const commands = new CommandRegistry([{ name: 'gate', execute: async context => {
    effects++; ready.resolve(); await release.promise; await context.stdout.write(new TextEncoder().encode('late')); return { exitCode: 7 };
  } }]);
  const execution = new DurableExecution('gate & exit 3', { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => { if (event.kind === 'finished') finished++; } });
  const completed = running.then(result => { settled = true; return result; });
  try {
    await ready.promise; await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false); assert.equal(finished, 0);
    release.resolve(); const result = await completed;
    assert.equal(execution.executionState, 'finished'); assert.equal(result.exitCode, 3); assert.equal(effects, 1); assert.equal(finished, 1);
    assert.equal(new TextDecoder().decode(result.stdout), 'late');
  } finally {
    release.resolve();
    if (execution.executionState !== 'finished') { controller.abort(); await completed.catch(() => undefined); await execution.run().catch(() => undefined); }
    await fs.destroy();
  }
});

test('the foreground completion boundary can pause while a stopped child waits for CONT', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), foreground = Promise.withResolvers<void>();
  let child = '', calls = 0, settled = false, boundaries = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'record & exit 3', execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
    if (event.kind === 'foreground-finished') { boundaries++; foreground.resolve(); return 'pause'; }
  } });
  const completed = running.then(result => { settled = true; return result; });
  try {
    await foreground.promise; await execution.pause();
    assert.equal(settled, false); assert.equal(calls, 0); assert.equal(execution.executionState, 'paused');
    const snapshot = JSON.parse(execution.snapshot());
    assert.equal(snapshot.frames.length, 0); assert.equal(snapshot.tasks[child].stopped, 'STOP');
    execution.deliverSignal('CONT', child); execution.resume();
    const result = await completed; assert.equal(result.exitCode, 3); assert.equal(calls, 1); assert.equal(boundaries, 1);
    assert.equal(execution.executionState, 'finished');
  } finally { controller.abort(); await completed.catch(() => undefined); await fs.destroy(); }
});
