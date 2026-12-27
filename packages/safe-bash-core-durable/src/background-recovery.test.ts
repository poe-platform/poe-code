import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of [
  '{ produce & } | copy',
  '{ : >/child && produce & } | copy',
  'value=$(: >/child && produce &); record "$value"',
  '{ { produce & } & } | copy',
  '(produce &) | copy',
  'produce | copy & wait',
  'value=$(produce &); record "$value"',
  'value=$( { produce & } | copy ); record "$value"',
]) test('background descendants keep streaming descriptors through every restore: ' + source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    let producers = 0, readers = 0;
    const rows: string[][] = [];
    const commands = new CommandRegistry([
      { name: 'produce', execute: async context => {
        producers++; for (const value of ['abc', 'def', 'ghi']) await context.stdout.write(new TextEncoder().encode(value)); return { exitCode: 0 };
      } },
      { name: 'copy', execute: async context => { readers++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    try {
      for (let count = 0; execution.executionState !== 'finished' && count < 600; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(producers, 1); assert.equal(readers, source.includes('copy') ? 1 : 0);
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.equal(new TextDecoder().decode(execution.result.stdout), source.startsWith('value=') ? '' : 'abcdefghi');
      assert.deepEqual(rows, source.startsWith('value=') ? [['abcdefghi']] : []);
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      assert.deepEqual(state.tasks, {}); assert.deepEqual(state.pipes, {}); assert.equal(execution.invocations.size, 0);
    } finally { await fs.destroy(); }
  }
});

test('execution drains background descendants after foreground logical completion', async () => {
  const fs = createMemoryFuseFileSystem();
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => { effects++; ready.resolve(); await release.promise; await context.stdout.write(new TextEncoder().encode('late')); return { exitCode: 7 }; } },
  ]);
  const source = 'gate & exit 3';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      if (!state.frames.length) break;
    }
    await ready.promise;
    assert.notEqual(execution.executionState, 'finished');
    execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    release.resolve(); await execution.run();
    assert.equal(execution.result.exitCode, 3); assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'late');
  } finally { release.resolve(); await fs.destroy(); }
});

test('substitution waits only for its live capture writers while redirected descendants keep running', async () => {
  const fs = createMemoryFuseFileSystem();
  const release = Promise.withResolvers<void>();
  const rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => { effects++; await release.promise; await context.stdout.write(new TextEncoder().encode('file')); return { exitCode: 0 }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'value=$(gate >/child &); release; record "$value"';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.deepEqual(rows, [['']]); assert.equal(execution.files.size, 0);
  } finally { release.resolve(); await fs.destroy(); }
});

test('background admission pauses before creation and enforces restored task and job ceilings', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'effect & wait';
  try {
    for (const limits of [{ maxTasks: 0 }, { maxJobs: 0 }, { maxCommands: 0 }]) {
      let execution = new DurableExecution(source, { commands, fs });
      assert.equal((await execution.step()).kind, 'before-background');
      const snapshot = execution.snapshot(); assert.deepEqual((JSON.parse(snapshot) as Snapshot).tasks, {});
      execution = DurableExecution.restore(source, snapshot, { commands, fs, limits });
      await assert.rejects(execution.step(), /limit/i); assert.equal(effects, 0);
    }
    const execution = new DurableExecution('effect & wait "$!"; effect &', { commands, fs, limits: { maxJobs: 1 } });
    await assert.rejects(execution.run(), /Job limit/); assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('background snapshots reject impossible job receipts and foreign wait ownership before effects', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'effect & wait "$!"';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    await execution.step(); await execution.step();
    const saved = execution.snapshot();
    const mutations: ((state: Snapshot) => void)[] = [
      state => { state.lastBackground = String(state.nextTask); },
      state => { state.jobs[0]!.id = '0'; },
      state => { state.jobs.push({ ...state.jobs[0]! }); },
      state => { state.jobs[0]!.status = 7; },
      state => { state.jobs[0]!.completed = state.sequence; },
      state => { state.jobs[0]!.number = 0; },
      state => { state.jobs[0]!.status = 7; state.jobs[0]!.completed = state.sequence; },
      state => { state.tasks[state.jobs[0]!.id]!.parent = state.jobs[0]!.id; },
      state => { state.tasks[state.jobs[0]!.id]!.scope = 0; },
      state => { state.retainedPipes.push('missing'); },
    ];
    for (const mutate of mutations) {
      const state = JSON.parse(saved) as Snapshot; mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /Invalid/);
    }
    assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

for (const source of [
  'yes | head & wait "$!"',
  '{ yes & } | head',
  '{ { yes & } & } | head',
]) test('early readers close background streaming writers without replay: ' + source, async () => {
  const fs = createMemoryFuseFileSystem();
  let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'yes', execute: async context => {
      producers++;
      try { for (let count = 0; count < 100; count++) await context.stdout.write(new TextEncoder().encode('y\n')); }
      catch (reason) { assert.equal((reason as { code: string }).code, 'EPIPE'); return { exitCode: 141 }; }
      throw new Error('Reader closure did not stop the producer');
    } },
    { name: 'head', execute: async context => {
      consumers++; for await (const bytes of context.stdin) { await context.stdout.write(bytes); break; }
      return { exitCode: 0 };
    } },
  ]);
  let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 2, maxOutputBytes: 64 } });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(producers, 1); assert.equal(consumers, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'y\n');
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('the host can interrupt a draining descendant after the foreground shell exits', async () => {
  const fs = createMemoryFuseFileSystem();
  const finished = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async context => {
    await new Promise<void>(resolve => { context.signal.addEventListener('abort', () => { resolve(); finished.resolve(); }, { once: true }); });
    return { exitCode: 0 };
  } }]);
  const source = 'gate & exit 3';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 100; count++) {
      await execution.step();
      if (!(JSON.parse(execution.snapshot()) as Snapshot).frames.length) break;
    }
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.frames.length, 0); assert.equal(Object.keys(state.tasks).length, 1);
    execution.deliverSignal('TERM', Object.keys(state.tasks)[0]!);
    execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await execution.run(); await finished.promise;
    assert.equal(execution.result.exitCode, 3); assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});
