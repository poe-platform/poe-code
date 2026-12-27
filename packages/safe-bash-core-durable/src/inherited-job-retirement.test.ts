import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const fixtures = [
  { before: '', body: 'wait %1; printf "$?"', output: '7\n', diagnostic: '' },
  { before: 'wait "$first";', body: 'wait "$first"; printf "$?"', output: '7\n', diagnostic: '' },
  { before: 'wait "$first";', body: 'wait %1; printf "$?"', output: '127\n', diagnostic: 'wait: %1: no such job\n' },
  { before: 'jobs %1 >&-;', body: 'wait "$first"; printf "$?"', output: '7\n', diagnostic: '' },
  { before: 'jobs %1 >&-;', body: 'inner=$(wait "$first"; printf "$?"); printf "$inner"', output: '7\n', diagnostic: '' },
  { before: 'gate &', body: 'wait %1; printf "$?"', output: '127\n', diagnostic: 'wait: %1: no such job\n' },
  { before: 'gate &', body: 'jobs %1; wait "$first"; printf "$?"', output: '7\n', diagnostic: 'jobs: %1: no such job\n' },
  { before: 'gate &', body: 'inner=$(wait "$first"; printf "$?"); printf "$inner"', output: '7\n', diagnostic: '' },
  { before: 'gate &', body: 'jobs -p; wait "$first"; printf "$?"', output: "4\n7\n", diagnostic: '' },
];

for (const fixture of fixtures) test('substitutions retain numeric receipts after retiring selectors: ' + fixture.before + fixture.body, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), settled = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
    let finishes = 0, gates = 0;
    const commands = new CommandRegistry([
      { name: 'finish', execute: () => { finishes++; return { exitCode: 7 }; } },
      { name: 'settle', execute: async () => { await settled.promise; return { exitCode: 0 }; } },
      { name: 'gate', execute: async () => { gates++; await released.promise; return { exitCode: 0 }; } },
      { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
    ]);
    const source = 'finish & first=$!; settle; ' + fixture.before + ' value=$(' + fixture.body + '); printf "$value"; release; wait';
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(); if (event.kind === 'background-leave') settled.resolve();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(finishes, 1); assert.equal(gates, fixture.before === 'gate &' ? 1 : 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.diagnostic);
      assert.equal(execution.result.exitCode, 0);
    } finally { settled.resolve(); released.resolve(); await fs.destroy(); }
  }
});

test('restored inherited receipts cannot resurrect a hidden parent selector', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = '{ exit 7; } & wait "$!"; value=$(wait "$!")';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 150; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      if (event.kind === 'before-wait' && state.inheritedJobs.length) { saved = state; break; }
    }
    assert.ok(saved); assert.equal(saved.inheritedJobs[0]!.listed, false);
    for (const mutate of [
      (state: Snapshot) => { state.inheritedJobs[0]!.listed = true; state.currentJob = '1'; state.previousJob = '1'; },
      (state: Snapshot) => { state.inheritedJobs = []; },
      (state: Snapshot) => { state.inheritedJobs[0]!.status = 9; },
      (state: Snapshot) => { state.inheritedJobs[0]!.id = '99'; },
    ]) {
      const invalid = structuredClone(saved); mutate(invalid);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/);
    }
    const restored = DurableExecution.restore(source, JSON.stringify(saved), { fs, commands });
    await restored.run(); assert.equal(restored.result.exitCode, 7); assert.equal(restored.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
