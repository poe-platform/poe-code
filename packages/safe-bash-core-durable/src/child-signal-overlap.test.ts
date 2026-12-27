import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Bash suppresses new CHLD notifications while its handler runs, even for a child born earlier.
for (const kill of [false, true]) test(`an existing child completing inside its stop handler does not notify again: ${kill}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let effects = 0, child = '';
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { effects++; return { exitCode: 7 }; } },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -m; n=0; trap '((n+=1)); echo release; wait -f "$!"; echo handler "$?"' CHLD; effect & wait -f "$!"; echo count "$n"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      if (event.kind === 'before-dispatch' && event.args[1] === 'release' && (JSON.parse(execution.snapshot()) as Snapshot).tasks[child]) {
        execution.deliverSignal('CONT', child); if (kill) execution.deliverSignal('KILL', child);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, kill ? 0 : 1);
    assert.deepEqual(rows, [['release'], ['handler', kill ? '137' : '7'], ['count', '1']]);
  } finally { await fs.destroy(); }
});

test('a later child completion still notifies after the previous handler returns', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let child = '', effects = 0;
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { effects++; return { exitCode: 7 }; } },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -m; n=0; trap '((n+=1)); echo release; wait -f "$!"' CHLD; effect & wait -f "$!"; effect; echo count "$n"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'background-started' && !child) { child = event.child; execution.deliverSignal('STOP', child); }
      if (event.kind === 'before-dispatch' && event.args[1] === 'release' && (JSON.parse(execution.snapshot()) as Snapshot).tasks[child]) execution.deliverSignal('CONT', child);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 2);
    assert.deepEqual(rows, [['release'], ['release'], ['count', '2']]);
  } finally { await fs.destroy(); }
});

test('a nested shell keeps its own child handler while its parent handles CHLD', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let child = '';
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => ({ exitCode: 7 }) },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -m; trap 'value=$(trap "echo inner" CHLD; echo release; : & wait); wait -f "$!"' CHLD; effect & wait -f "$!"; echo done`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 600 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'background-started' && !child) { child = event.child; execution.deliverSignal('STOP', child); }
      if (event.kind === 'before-dispatch' && event.args[1] === 'release') execution.deliverSignal('CONT', child);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['release'], ['inner'], ['done']]);
  } finally { await fs.destroy(); }
});

test('completion during a different signal handler retains the pending CHLD notification', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let child = '';
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => ({ exitCode: 7 }) },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `trap 'echo child' CHLD; trap 'echo release; wait "$!"' USR1; effect & wait; echo done`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'background-started') {
        child = event.child; execution.deliverSignal('STOP', child); execution.deliverSignal('USR1', '0');
      }
      if (event.kind === 'before-dispatch' && event.args[1] === 'release') execution.deliverSignal('CONT', child);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['release'], ['child'], ['done']]);
  } finally { await fs.destroy(); }
});
