import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import { readFuseFile } from 'safe-bash-contracts';
import type { Snapshot } from './machine.js';

for (const next of ['wait -n', 'wait -n %1']) test('listing a running job keeps it eligible for ' + next, async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  let calls = 0, selected = false;
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { calls++; await released.promise; return { exitCode: 7 }; } }]);
  const source = 'gate & jobs -n; ' + next;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (frame?.kind === 'wait' && frame.phase === 'wait' && state.jobs[0]?.status === null) {
        assert.equal(state.jobs[0].notified, true); selected = true; released.resolve();
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(selected, true); assert.equal(calls, 1);
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Running                 gate &\n');
  } finally { released.resolve(); await fs.destroy(); }
});

for (const selector of ['jobs', 'wait']) test(selector + ' selects raw byte job names without decoding them', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await released.promise; return { exitCode: 7 }; } },
    { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
  ]);
  const bytes = (text: string): number[] => [...new TextEncoder().encode(text)];
  const source = Uint8Array.from([...bytes('gate '), 255, ...bytes(' & ' + (selector === 'wait' ? 'release; ' : '') + selector + " %?'"), 255, ...bytes("'; " + (selector === 'jobs' ? 'release; ' : '') + 'wait "$!"')]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
    assert.deepEqual([...execution.result.stdout], selector === 'jobs' ? [...bytes('[1]+  Running                 gate '), 255, ...bytes(' &\n')] : []);
    assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); await fs.destroy(); }
});

test('jobs -x preserves prefix assignments, literal arguments and one redirected invocation', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } },
    { name: 'printf', execute: async context => {
      rows.push([...context.args]); await context.stdout.write(new TextEncoder().encode(context.env.PREFIX + ':' + context.args.join(':'))); return { exitCode: 9 };
    } },
  ]);
  const source = 'gate & PREFIX=once jobs -x printf %1 \'$HOME\' "two words" > /result; status=$?; wait; exit "$status"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-command' && rows.length) released.resolve();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 9);
    assert.deepEqual(rows, [["3","$HOME","two words"]]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'once:3:$HOME:two words');
    assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); await fs.destroy(); }
});

test('job listings stream through bounded pipes and preserve their output cursor', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>();
  let readers = 0, writes = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { readers++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
    { name: 'release', execute: () => { released.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'gate & jobs | copy; release; wait';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'after-shell-write') writes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(readers, 1); assert.ok(writes > 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Running                 gate &\n');
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); await fs.destroy(); }
});

test('jobs frame validation rejects altered options, cursors, assignments and replacements', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'jobs -x : %missing';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-jobs') { /* Stop before substitutions. */ }
    const snapshot = execution.snapshot();
    for (const patch of [
      { options: { index: 1, format: 'short', state: null, execute: true } },
      { index: 1 }, { selected: ['1'] }, { transformed: ['anything'] }, { word: 1 }, { assignments: { forged: 'value' } },
      { phase: 'finish' }, { status: 1 },
    ]) {
      const state = JSON.parse(snapshot) as Snapshot; Object.assign(state.frames.at(-1)!, patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid/);
    }
  } finally { await fs.destroy(); }
});

test('a job completion becomes reportable again after its running state was listed', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), settled = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await released.promise; return { exitCode: 7 }; } },
    { name: 'settle', execute: async () => { released.resolve(); await settled.promise; return { exitCode: 0 }; } },
  ]);
  const source = 'gate & jobs -n; settle; jobs -n; jobs -n; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'background-leave') settled.resolve();
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Running                 gate &\n[1]+  Exit 7                  gate\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); settled.resolve(); await fs.destroy(); }
});

test('jobs -x retains earlier replacements when a signal removes a later selector', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), rows: string[][] = [];
  let delivered = false, effects = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await released.promise; return { exitCode: 7 }; } },
    { name: 'external', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'printf', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap "wait %1; external" USR1; gate & jobs -x printf %1 %1; wait "$!"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (!delivered && frame?.kind === 'jobs' && frame.index === 2) { delivered = true; released.resolve(); execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(delivered, true); assert.equal(effects, 1); assert.deepEqual(rows, [["3","%1"]]);
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7); assert.equal(execution.result.stderr.length, 0);
  } finally { released.resolve(); await fs.destroy(); }
});

test('jobs byte diagnostics retain the offending byte through partial piped writes', async () => {
  const fs = createMemoryFuseFileSystem(); let readers = 0, writes = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    readers++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = 'set -o pipefail; jobs -é |& copy';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'after-shell-write') writes++;
      execution = DurableExecution.restore(source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings });
    }
    const expected = [...new TextEncoder().encode('jobs: -'), 195, ...new TextEncoder().encode(': invalid option\nusage: jobs [-lnprs] [jobspec ...] or jobs -x command [args]\n')];
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 2);
    assert.deepEqual([...execution.result.stdout], expected); assert.equal(execution.result.stderr.length, 0);
    assert.equal(readers, 1); assert.ok(writes > 1);
  } finally { await fs.destroy(); }
});

test('a live run pauses before jobs changes notifications and resumes once', async () => {
  const fs = createMemoryFuseFileSystem(), released = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await released.promise; return { exitCode: 0 }; } }]);
  const source = 'gate & jobs -n; jobs -n; wait';
  const execution = new DurableExecution(source, { fs, commands });
  let paused = false;
  try {
    const running = execution.run({ onBoundary: event => {
      if (event.kind === 'before-jobs' && !paused) { paused = true; reached.resolve(); return 'pause'; }
      if (event.kind === 'before-wait') released.resolve();
    } });
    await reached.promise; await execution.pause();
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.jobs[0]!.notified, false); assert.equal(execution.result.stdout.length, 0);
    execution.resume(); await running;
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Running                 gate &\n');
    assert.equal(execution.result.exitCode, 0);
  } finally { released.resolve(); await fs.destroy(); }
});
