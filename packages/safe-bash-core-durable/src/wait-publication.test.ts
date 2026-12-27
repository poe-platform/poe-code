import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const [handler, destination, child] of [
  ['wait', 'result', false], ['( : )', 'result', false], ['value=$( : )', 'result', false],
  [': &', 'result', false], ['wait', 'result[0]', false], ['wait', 'result', true],
] as const) test('wait publication survives a signal handler changing job state: ' + handler + ' / ' + destination + ' / ' + child, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    let effects = 0;
    const commands = new CommandRegistry([
      { name: 'finish', execute: () => { effects++; return { exitCode: 7 }; } },
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const body = `trap '${handler}' USR1; finish & child=$!; wait -p '${destination}' "$child"; record "$?" "\${result[0]}"`;
    const source = child ? '{ ' + body + '; } & wait' : body;
    let execution = new DurableExecution(source, { commands, fs });
    let delivered = false, result = '';
    try {
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        const state = JSON.parse(execution.snapshot()) as Snapshot;
        const task = event.task ? state.tasks[event.task]! : state;
        const frame = task?.frames.at(-1);
        if (!delivered && frame?.kind === 'wait' && frame.phase === 'publish') {
          delivered = true; result = frame.result!.id; execution.deliverSignal('USR1', event.task ?? '0');
        }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(delivered, true); assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
      assert.deepEqual(rows, [['7', result]]); assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    } finally { await fs.destroy(); }
  }
});

for (const phase of ['select', 'wait'] as const) test('a signal can consume jobs already selected by a pending wait: ' + phase, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'finish', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap \'wait "$child"; wait\' USR1; finish & child=$!; wait -n -p result "$child" "$child"; record "$?" "${result-unset}"';
  let execution = new DurableExecution(source, { commands, fs });
  let delivered = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const state = JSON.parse(execution.snapshot()) as Snapshot, frame = state.frames.at(-1);
      if (!delivered && frame?.kind === 'wait' && frame.phase === phase && frame.selected.length) {
        delivered = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(delivered, true); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[phase === 'select' ? '127' : '138', 'unset']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), phase === 'select' ? 'wait: 3: no such job\n' : '');
  } finally { await fs.destroy(); }
});

test('wait completion receipts remain source bound and consistent with retained job records', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = '{ exit 7; } & wait -p result "$!"';
  const execution = new DurableExecution(source, { commands, fs });
  try {
    let saved: Snapshot | undefined;
    for (let count = 0; count < 120; count++) {
      await execution.step(); const state = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = state.frames.at(-1);
      if (frame?.kind === 'wait' && frame.phase === 'publish') { saved = state; break; }
    }
    assert.ok(saved);
    const mutations: ((state: Snapshot, receipt: Snapshot['jobs'][number]) => void)[] = [
      (state, receipt) => { receipt.completed = state.sequence + 1; },
      (_state, receipt) => { receipt.list = 999; },
      (_state, receipt) => { receipt.notified = false; },
      (_state, receipt) => { receipt.status = null; receipt.completed = null; },
      (state, receipt) => { receipt.status = 6; const frame = state.frames.at(-1)!; if (frame.kind === 'wait') frame.status = 6; },
      (_state, receipt) => { receipt.completed = 0; },
      (_state, receipt) => { receipt.number = 2; },
    ];
    for (const mutate of mutations) {
      const invalid: Snapshot = structuredClone(saved);
      const frame = invalid.frames.at(-1)!;
      assert.equal(frame.kind, 'wait'); if (frame.kind !== 'wait') throw new Error('Missing wait');
      assert.ok(frame.result); mutate(invalid, frame.result);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { commands, fs }), /Invalid/);
    }
  } finally { await execution.run(); await fs.destroy(); }
});
