import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('inherited wait publication rejects forged observations and completed receipts', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await released.promise; return { exitCode: 7 }; } }]);
  const source = 'gate & value=$(wait -p result %1)';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 150; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (frame?.kind === 'wait' && frame.phase === 'publish') { saved = state; break; }
    }
    assert.ok(saved);
    for (const patch of [
      { observation: 'invented' }, { status: 7 }, { inherited: false }, { inherited: undefined }, { number: 2 }, { completed: null },
    ]) {
      const invalid: Snapshot = structuredClone(saved), frame = invalid.frames.at(-1)!;
      assert.equal(frame.kind, 'wait'); if (frame.kind !== 'wait') throw new Error('Missing wait');
      Object.assign(frame.result!, patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    }
  } finally { released.resolve(); await execution.run(); await fs.destroy(); }
});

test('owned wait receipts cannot be reclassified as inherited observations', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = '{ exit 7; } & wait -p result %1';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 150; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (frame?.kind === 'wait' && frame.phase === 'publish') { saved = state; break; }
    }
    assert.ok(saved); const frame = saved.frames.at(-1)!;
    if (frame.kind !== 'wait' || !frame.result) throw new Error('Missing receipt');
    frame.result.inherited = true;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid/);
    await execution.run(); const completed = JSON.parse(execution.snapshot()) as Snapshot; completed.status = -1;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(completed), { fs, commands }), /Invalid/);
  } finally { await fs.destroy(); }
});

test('a signal can consume an inherited listing while its earlier outcome awaits publication', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  let delivered = false, children = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { children++; await released.promise; return { exitCode: 7 }; } },
    { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
    { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'gate & value=$(trap "wait; jobs >&-" USR1; wait -p result %1; printf "$?" "$result"); printf "$value"; release; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (!delivered && frame?.kind === 'wait' && frame.phase === 'publish' && frame.result?.inherited) {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(delivered, true); assert.equal(children, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 7); assert.equal(new TextDecoder().decode(execution.result.stdout), "-1:3\n");
    assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); await fs.destroy(); }
});
