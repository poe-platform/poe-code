import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const signal of ['HUP', 'TERM'] as const) for (const caught of [false, true]) for (const operand of ['"$last"', '%1']) test('wait distinguishes fatal TERM from an explicit exit in its handler: ' + signal + '/' + caught + '/' + operand, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'trigger', execute: () => { assert.fail('Terminated command ran'); } },
    { name: 'right', execute: () => ({ exitCode: 8 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const status = signal === 'TERM' ? 143 : 129;
  const source = 'left(){ trap ' + (caught ? "'exit " + status + "'" : '-') + ' ' + signal + '; trigger; }; set -m; left | right & last=$!; wait -p selected ' + operand + '; record "$?" "${selected-unset}"; bg; wait "$last"';
  let execution = new DurableExecution(source, { fs, commands }), stopped = '', observed = false;
  try {
    for (let count = 0; count < 650 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'trigger') execution.deliverSignal(signal, event.task);
      if (!stopped && event.kind === 'before-dispatch' && event.args[0] === 'right') { stopped = event.task!; execution.deliverSignal('STOP', stopped); }
      const state = JSON.parse(execution.snapshot()) as Snapshot, first = state.jobs[0]?.processes?.[0];
      if (first?.status === status) { observed = true; assert.equal(first.signal, caught ? undefined : signal); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(observed, true); assert.equal(execution.result.exitCode, 8);
    assert.deepEqual(rows, [[caught ? operand === '%1' ? signal === 'HUP' ? '2' : '1' : '127' : '128', caught && operand !== '%1' ? 'unset' : stopped]]);
  } finally { await fs.destroy(); }
});
