import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash batches preserve the selected action and restore the interrupted pipeline after the batch.
for (const pipefail of [false, true]) for (const action of ['', 'trap - CHLD', `trap 'echo replacement' CHLD`])
  test(`child batches retain handler selection and statuses: pipefail=${pipefail}, action=${action}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    let effects = 0;
    const commands = new CommandRegistry([
      { name: 'fail', execute: () => ({ exitCode: 7 }) },
      { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
      { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const handler = `echo child "$?" "${'${PIPESTATUS[*]}'}"; effect; ${action}`;
    const source = `${pipefail ? 'set -o pipefail;' : ''} trap '${handler.split("'").join("'\\''")}' CHLD; fail | :; echo done "$?" "${'${PIPESTATUS[*]}'}"`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(effects, 2);
      assert.deepEqual(rows, [['child', pipefail ? '7' : '0', '7 0'], ['child', '0', '0'], ['done', pipefail ? '7' : '0', '7 0']]);
      assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });

test('a batch retains its remaining count after the first handler and rejects forged progress', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `trap effect CHLD; : | : | :`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let step = 0; step < 200; step++) {
      const event = await execution.step();
      if (event.kind === 'trap-leave' && event.signal === 'CHLD') { reached = true; break; }
    }
    assert.equal(reached, true); assert.equal(effects, 1);
    const snapshot = execution.snapshot();
    const state = JSON.parse(snapshot), signal = state.frames.find((frame: { kind: string }) => frame.kind === 'signal');
    assert.equal(signal.children.remaining, 3);
    for (const remaining of [0, -1, 0.5, '2', Number.MAX_SAFE_INTEGER]) {
      const forged = JSON.parse(snapshot);
      forged.frames.find((frame: { kind: string }) => frame.kind === 'signal').children.remaining = remaining;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
    }
    for (const mutation of ['signal', 'pipelineStatus', 'version']) {
      const forged = JSON.parse(snapshot), frame = forged.frames.find((frame: { kind: string }) => frame.kind === 'signal');
      if (mutation === 'signal') frame.signal = 'USR1';
      else if (mutation === 'pipelineStatus') frame.children.pipelineStatus = { invalid: true };
      else forged.version = 147;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    await execution.run(); assert.equal(effects, 3); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('a live pause between child handlers restores only the remaining effects and original budget', async () => {
  const fs = createMemoryFuseFileSystem(), abort = new AbortController();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `trap effect CHLD; : | : | :; effect`;
  const execution = new DurableExecution(source, { fs, commands, signal: abort.signal, limits: { maxCommands: 8 } });
  const paused = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'trap-leave' && event.signal === 'CHLD') { paused.resolve(); return 'pause'; }
  } });
  const completed = running.then(() => { paused.resolve(); }, () => { paused.resolve(); });
  try {
    await paused.promise; await execution.pause();
    assert.equal(execution.executionState, 'paused'); assert.equal(effects, 1);
    const snapshot = execution.snapshot(); abort.abort(); await completed;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: 1000 } });
    await assert.rejects(restored.run(), /command limit/i); assert.equal(effects, 3);
  } finally { abort.abort(); await completed; await fs.destroy(); }
});

for (const status of [0, 7]) for (const action of ['exit 9', 'set -e; false'])
  test(`leaving a child batch preserves its interrupted exit status: ${status}, ${action}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const commands = new CommandRegistry([
      { name: 'effect', execute: () => ({ exitCode: status }) },
      { name: 'false', execute: () => ({ exitCode: 1 }) },
      { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = `trap 'echo child; ${action}' CHLD; trap 'echo exit "$?"' EXIT; effect; echo bad`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 300 && execution.executionState !== 'finished'; step++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, status);
      assert.deepEqual(rows, [['child'], ['exit', String(status)]]); assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });

test('KILL inside a child batch overrides the interrupted status and skips exit handlers', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0, killed = false;
  const commands = new CommandRegistry([
    { name: 'fail', execute: () => ({ exitCode: 7 }) },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = `trap effect CHLD; trap effect EXIT; fail`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 200 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' && event.signal === 'CHLD') { execution.deliverSignal('KILL'); killed = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(killed, true); assert.equal(effects, 0);
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 137);
  } finally { await fs.destroy(); }
});
