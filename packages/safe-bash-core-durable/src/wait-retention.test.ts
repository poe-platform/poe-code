import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash stdin results after all children have completed before bare wait.
// The host barrier controls completion without timers or native processes.
const fixtures = [
  { prefix: 'finish & child=$!;', children: 1, tail: 'wait; wait "$child"; record "$?"; wait "$child"; record "$?"', rows: [['7'], ['7']], stderr: '' },
  { prefix: 'finish & child=$!;', children: 1, tail: 'wait; wait; wait "$child"; record "$?"', rows: [['7']], stderr: '' },
  { prefix: 'finish & child=$!;', children: 1, tail: 'wait; wait -n "$child"; record "$?"; wait "$child"; record "$?"', rows: [['7'], ['7']], stderr: '' },
  { prefix: 'finish & child=$!;', children: 1, tail: 'wait; wait %1; record "$?"', rows: [['7']], stderr: '' },
  { prefix: 'finish & child=$!;', children: 1, tail: 'wait "$child"; wait; wait "$child"; record "$?"', rows: [['127']], stderr: 'wait: pid 3 is not a child of this shell\n' },
  { prefix: 'finish & first=$!; finish & last=$!;', children: 2, tail: 'wait; wait "$first"; record "$?"; wait "$last"; record "$?"', rows: [['127'], ['7']], stderr: 'wait: pid 3 is not a child of this shell\n' },
  { prefix: 'finish & first=$!; finish & last=$!;', children: 2, tail: 'wait "$first"; wait; wait "$last"; record "$?"', rows: [['7']], stderr: '' },
  { prefix: 'finish & child=$!;', children: 1, tail: 'wait -p result; record "$?" "${result-unset}"; wait "$child"; record "$?"', rows: [['0', 'unset'], ['7']], stderr: '' },
];
for (const fixture of fixtures) test('bare wait retains the unconsumed last completed job: ' + fixture.tail, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const settled = Promise.withResolvers<void>();
    let completed = 0;
    const commands = new CommandRegistry([
      { name: 'finish', execute: () => ({ exitCode: 7 }) },
      { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = fixture.prefix + ' settle; ' + fixture.tail;
    let execution = new DurableExecution(source, { commands, fs });
    try {
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'background-leave' && ++completed === fixture.children) settled.resolve();
        if (event.kind === 'before-wait') {
          const state = JSON.parse(execution.snapshot()) as Snapshot;
          assert.ok(state.jobs.every(job => job.status !== null), 'The completion barrier must precede wait');
        }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, fixture.rows);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    } finally { settled.resolve(); await fs.destroy(); }
  }
});

test('bare wait selects each running child separately and retains a later child completed meanwhile', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const released = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'first', execute: async () => { await released.promise; return { exitCode: 3 }; } },
    { name: 'last', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'first & first=$!; last & last=$!; wait; wait "$first"; record "$?"; wait "$last"; record "$?"';
  let execution = new DurableExecution(source, { commands, fs });
  let waiting = false, lastLeaving = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (event.kind === 'background-leave' && event.task === '4') lastLeaving = true;
      if (frame?.kind === 'wait' && frame.all && frame.phase === 'wait' && frame.selected.includes('3')) waiting = true;
      if (waiting && lastLeaving) released.resolve();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(waiting, true); assert.equal(lastLeaving, true); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['127'], ['7']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'wait: pid 3 is not a child of this shell\n');
  } finally { released.resolve(); await fs.destroy(); }
});

test('restore rejects a bare wait selecting multiple live children at once', async () => {
  const fs = createMemoryFuseFileSystem();
  const released = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } }]);
  const source = 'gate & gate & wait';
  const execution = new DurableExecution(source, { commands, fs });
  let restored: DurableExecution | undefined;
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 100; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (frame?.kind === 'wait' && frame.all && frame.phase === 'wait') { saved = state; break; }
    }
    assert.ok(saved); const frame = saved.frames.at(-1)!; assert.equal(frame.kind, 'wait');
    if (frame.kind !== 'wait') throw new Error('Missing wait');
    assert.deepEqual(frame.selected, ['3']); frame.selected.push('4');
    assert.throws(() => { restored = DurableExecution.restore(source, JSON.stringify(saved), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); }, /Invalid/);
  } finally { released.resolve(); await (restored ?? execution).run(); await fs.destroy(); }
});
