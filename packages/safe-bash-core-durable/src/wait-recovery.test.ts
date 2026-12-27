import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const args of ['', '"$child"', '-n "$child"', '-p done "$child"']) test('caught signals interrupt wait without consuming the child: ' + args, async () => {
  const fs = createMemoryFuseFileSystem();
  const release = Promise.withResolvers<void>();
  const rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `trap 'record trap "$?" "\${done-unset}"; release' USR1; gate & child=$!; wait ${args}; record wait "$?" "\${done-unset}"; wait "$child"; record again "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  let delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = state.frames.at(-1);
      if (!delivered && event.kind === 'before-wait' && frame?.kind === 'wait' && frame.phase === 'wait') {
        delivered = true; execution.deliverSignal('USR1', '0');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(delivered, true); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['trap', '138', 'unset'], ['wait', '138', 'unset'], ['again', '7']]);
  } finally { release.resolve(); await fs.destroy(); }
});

test('restore rejects a wait result for a child that has not completed', async () => {
  const fs = createMemoryFuseFileSystem();
  const release = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } }]);
  const source = 'gate & wait -p done "$!"';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 100; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = state.frames.at(-1);
      if (frame?.kind === 'wait' && frame.phase === 'wait') { saved = state; break; }
    }
    assert.ok(saved); const frame = saved.frames.at(-1)!; assert.equal(frame.kind, 'wait');
    if (frame.kind !== 'wait') throw new Error('Missing wait frame');
    frame.phase = 'publish'; frame.result = { ...saved.jobs[0]!, listed: false, notified: true, status: 7, completed: saved.sequence }; frame.status = 7;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
  } finally { release.resolve(); await execution.run(); await fs.destroy(); }
});

test('restore rejects moving a wait receipt from its child shell to the root', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = '{ : & wait; } & wait';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 100; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot;
      if (Object.values(state.tasks).some(task => task.jobs.length)) { saved = state; break; }
    }
    assert.ok(saved);
    const parent = Object.values(saved.tasks).find(task => task.jobs.length)!;
    const moved = parent.jobs.shift()!; moved.number = 2; saved.jobs.push(moved);
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { commands, fs }), /Invalid/);
  } finally { await execution.run(); await fs.destroy(); }
});
