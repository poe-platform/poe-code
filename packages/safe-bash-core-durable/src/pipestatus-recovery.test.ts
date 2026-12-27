import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('a signal preserves the interrupted pipeline statuses across every handler checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'status', execute: context => { calls++; return { exitCode: Number(context.args[0]) }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `trap 'record handler "$?" "\${PIPESTATUS[@]}"; status 9' USR1; status 7 | :; record parent "$?" "\${PIPESTATUS[@]}"`;
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'after-command' && !('task' in event) && event.offset === source.indexOf('status 7')) {
        delivered = true; execution.deliverSignal('USR1', '0');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(delivered); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['handler', '0', '7', '0'], ['parent', '0', '7', '0']]);
    assert.equal(calls, 2);
  } finally { await fs.destroy(); }
});

test('trap status snapshots reject missing or malformed saved bindings', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = "trap ':' EXIT; (exit 7) | :";
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step(); if (event.kind === 'trap-enter' && !('task' in event)) break;
    }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.deepEqual(state.frames.at(-1).pipelineStatus, { kind: 'indexed', elements: [['0', '7'], ['1', '0']] });
    for (const pipelineStatus of [undefined, 7, {}, { kind: 'indexed', elements: [['0', 7]] }, { kind: 'indexed', elements: [['0', '7'], ['0', '0']] }]) {
      const invalid = JSON.parse(snapshot); invalid.frames.at(-1).pipelineStatus = pipelineStatus;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    state.version = 135;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});

test('restored foreground receipts reject missing, wrong-length, and invalid stage statuses', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'set -m; ! (exit 7) | (exit 3)';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step(); if (event.kind === 'foreground-leave') break;
    }
    const snapshot = execution.snapshot(), state = JSON.parse(snapshot);
    assert.equal(state.frames.at(-1).kind, 'foreground-wait');
    assert.deepEqual(state.frames.at(-1).statuses, [7, 3]);
    for (const statuses of [null, [], [7], [7, 3, 0], [7, -1], [7, 256], ['7', 3]]) {
      const invalid = JSON.parse(snapshot); invalid.frames.at(-1).statuses = statuses;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
    }
    const missing = JSON.parse(snapshot); delete missing.frames.at(-1).statuses;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(missing), { fs, commands }), /snapshot/i);
  } finally { await fs.destroy(); }
});
