import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('inherited job listings reject forged provenance, completion and authority', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } }]);
  const source = 'gate & value=$(jobs); : & wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'before-jobs') { saved = JSON.parse(execution.snapshot()) as Snapshot; break; }
    }
    assert.ok(saved); assert.equal(saved.inheritedJobs.length, 1);
    for (const mutate of [
      (state: Snapshot) => { state.inheritedJobs[0]!.number = 2; },
      (state: Snapshot) => { state.inheritedJobs[0]!.list = 2; },
      (state: Snapshot) => { state.inheritedJobs[0]!.status = 7; state.inheritedJobs[0]!.completed = state.sequence; },
      (state: Snapshot) => { state.jobs = state.inheritedJobs; state.inheritedJobs = []; },
    ]) {
      const invalid = structuredClone(saved); mutate(invalid);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
    }
    execution = DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    released.resolve(); await execution.run();
    const completed = JSON.parse(execution.snapshot()) as Snapshot;
    completed.inheritedJobs = [{ ...saved.inheritedJobs[0]!, status: 0, completed: completed.sequence }];
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(completed), { fs, commands }), /Invalid/);
  } finally { released.resolve(); await fs.destroy(); }
});

test('inherited listings consume the saved job limit before admitting another child', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { calls++; await released.promise; return { exitCode: 0 }; } }]);
  const source = 'gate & value=$(gate & jobs)';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxJobs: 1 } });
  try {
    let reached = false;
    for (let count = 0; count < 150; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'before-background' && (JSON.parse(execution.snapshot()) as Snapshot).inheritedJobs.length) { reached = true; break; }
    }
    assert.equal(reached, true);
    await assert.rejects(async () => { for (let count = 0; count < 100; count++) await execution.step(); }, /Job limit/);
    assert.equal(calls, 1);
  } finally { released.resolve(); await fs.destroy(); }
});

test('parent completion updates its receipt without changing a substitution listing already reported', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await released.promise; return { exitCode: 7 }; } },
    { name: 'settle', execute: async () => { released.resolve(); await settled.promise; return { exitCode: 0 }; } },
    { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
  ]);
  const source = 'gate & value=$(jobs -n; settle; jobs -n); printf "$value"; jobs -n; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'background-leave') settled.resolve();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Running                 gate &\n[1]+  Exit 7                  gate\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); settled.resolve(); await fs.destroy(); }
});
