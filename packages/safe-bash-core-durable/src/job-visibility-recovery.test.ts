import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const [tail, boundary, hidden] of [
  ['external', 'before-invocation', true], ['printf', 'before-invocation', false],
  ['( : )', 'subshell-enter', true], ['value=$( : )', 'substitution-enter', true],
  [': | :', 'pipeline-stage-enter', true], [': &', 'before-background', true],
] as const) test('job cleanup begins after the launch boundary and survives restoration: ' + tail, async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'finish', execute: () => ({ exitCode: 7 }) },
    { name: 'external', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'printf', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = 'finish & child=$!; wait "$child"; ' + tail + (tail.endsWith('&') ? ' ' : '; ') + 'wait "$child"';
  let execution = new DurableExecution(source, { commands, fs });
  let seen = false, checked = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      const job = state.jobs.find(job => job.id === '3') ?? state.frames.flatMap(frame =>
        (frame.kind === 'subshell' || frame.kind === 'substitution') && frame.saved ? frame.saved.jobs : []).find(job => job.id === '3');
      if (!seen && event.kind === boundary && job?.notified && !event.task) {
        assert.equal(job.listed, true); assert.equal(effects, 0); seen = true;
      } else if (seen && !checked) {
        assert.ok(job); assert.equal(job.listed, !hidden); checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(seen, true); assert.equal(checked, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 7); assert.equal(effects, tail === 'external' || tail === 'printf' ? 1 : 0);
  } finally { await fs.destroy(); }
});

test('job notification validation rejects hidden running or unnotified hidden receipts', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = '{ exit 7; } & wait "$!"; :';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    await execution.step(); await execution.step();
    const running = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(running.jobs[0]!.status, null);
    for (const patch of [{ listed: false, notified: true }, { listed: false }, { notified: undefined }]) {
      const invalid = structuredClone(running); Object.assign(invalid.jobs[0]!, patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { commands, fs }), /Invalid/);
    }
    let completed: Snapshot | undefined;
    for (let count = 0; count < 100; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot;
      if (state.jobs[0]?.notified) { completed = state; break; }
    }
    assert.ok(completed); completed.jobs[0]!.listed = false; completed.jobs[0]!.notified = false;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(completed), { commands, fs }), /Invalid/);
  } finally { await execution.run(); await fs.destroy(); }
});

test('live pause preserves selector visibility until the external invocation is resumed', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'external', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = '{ exit 7; } & wait "$!"; external; wait "$!"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    const reached = Promise.withResolvers<void>();
    const completed = execution.run({ onBoundary: event => {
      if (event.kind === 'before-invocation') { reached.resolve(); return 'pause'; }
    } });
    await reached.promise;
    await execution.pause();
    assert.equal(execution.executionState, 'paused'); assert.equal(effects, 0);
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.jobs[0]!.listed, true); assert.equal(state.jobs[0]!.notified, true);
    execution.resume(); await completed;
    assert.equal(execution.result.exitCode, 7); assert.equal(effects, 1);
    execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal(execution.result.exitCode, 7);
  } finally { await fs.destroy(); }
});
