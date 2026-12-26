import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('current and previous selectors reject missing and hidden job references', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'external', execute: () => ({ exitCode: 0 }) }]);
  const source = '{ exit 7; } & wait %1; external; :';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let visible: Snapshot | undefined, hidden: Snapshot | undefined;
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      if (event.kind === 'before-invocation') visible = state;
      if (event.kind === 'after-command' && event.offset === source.indexOf('external')) { hidden = state; break; }
    }
    assert.ok(visible); assert.ok(hidden);
    assert.equal(visible.currentJob, "3"); assert.equal(visible.previousJob, "3");
    assert.equal(hidden.currentJob, null); assert.equal(hidden.previousJob, null); assert.equal(hidden.jobs[0]!.id, '3');
    for (const patch of [
      { currentJob: '99' }, { previousJob: '99' }, { currentJob: null }, { previousJob: null }, { currentJob: 1 },
    ]) {
      const invalid: Snapshot = structuredClone(visible); Object.assign(invalid, patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/);
    }
    hidden.currentJob = '3'; hidden.previousJob = '3';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(hidden), { fs, commands }), /Invalid/);
  } finally { await execution.run(); await fs.destroy(); }
});

test('a live pause before background creation preserves the old selectors until launch', async () => {
  const fs = createMemoryFuseFileSystem(), reached = Promise.withResolvers<void>(), released = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
  let gates = 0, paused = false;
  const commands = new CommandRegistry([
    { name: 'finish', execute: () => ({ exitCode: 7 }) },
    { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
    { name: 'gate', execute: async () => { gates++; await released.promise; return { exitCode: 0 }; } },
    { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'finish & settle; gate & jobs -p %-; release; wait';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    const running = execution.run({ onBoundary: event => {
      if (event.kind === 'background-leave') settled.resolve();
      if (event.kind === 'before-background' && event.offset === source.indexOf('gate') && !paused) { paused = true; reached.resolve(); return 'pause'; }
    } });
    await reached.promise; await execution.pause(); const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.currentJob, "3"); assert.equal(state.previousJob, "3"); assert.equal(gates, 0);
    execution.resume(); await running;
    assert.equal(new TextDecoder().decode(execution.result.stdout), '4\n'); assert.equal(execution.result.stderr.length, 0);
    assert.equal(execution.result.exitCode, 0); assert.equal(gates, 1);
  } finally { released.resolve(); settled.resolve(); await fs.destroy(); }
});
