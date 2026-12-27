import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of ['(:)', 'value=$(:)', '(:) | (:)', '(:) & wait', 'coproc { :; }; wait']) {
  test(`process identity ownership is validated across ${source}`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    let execution = new DurableExecution(source, { fs, commands }), checked = false;
    try {
      for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        const snapshot = execution.snapshot(), saved = JSON.parse(snapshot) as Snapshot;
        for (const processId of [null, 0, '', '0', String(saved.nextTask), '01']) {
          const invalid = structuredClone(saved); Object.assign(invalid, { processId });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
        for (const change of ['parent-value', 'parent-protection', 'reserved-identity', 'cached-identity']) {
          const invalid = structuredClone(saved);
          if (change === 'parent-value') invalid.variables.PPID = '99';
          if (change === 'parent-protection') invalid.readonlyVariables = invalid.readonlyVariables.filter(name => name !== 'PPID');
          if (change === 'reserved-identity') invalid.variables.BASHPID = { kind: 'pid', value: '1', pid: '1' };
          if (change === 'cached-identity') invalid.variables.BASHPID = { kind: 'pid', value: '2', pid: '2', exported: String(saved.nextTask) };
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
        if (saved.processId !== '2') {
          checked = true;
          const invalid = structuredClone(saved); invalid.processId = '2';
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
        const child = Object.values(saved.tasks)[0];
        if (child) {
          checked = true;
          const invalid = structuredClone(saved); Object.values(invalid.tasks)[0]!.processId = '2';
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
        execution = DurableExecution.restore(source, snapshot, { fs, commands });
      }
      assert.equal(execution.executionState, 'finished'); assert.ok(checked);
    } finally { await fs.destroy(); }
  });
}

for (const body of ['(stop)', 'value=$(stop)', '(stop) & wait', '(stop) | :']) for (const signal of ['CONT', 'KILL'] as const) {
  test(`stopped virtual identity survives restore and ${signal}: ${body}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [], commands = new CommandRegistry([
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = `stop() { trap 'record exit "$BASHPID"' EXIT; kill -STOP "$BASHPID"; record child "$BASHPID"; }; ${body}; record parent "$BASHPID"`;
    let execution = new DurableExecution(source, { fs, commands }), stopped = false, target: string | undefined;
    try {
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'before-kill-delivery') target = event.target;
        const snapshot = execution.snapshot();
        execution = DurableExecution.restore(source, snapshot, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'signal' && event.action === 'stop') {
          stopped = true;
          const saved = JSON.parse(snapshot) as Snapshot, task = event.task ? saved.tasks[event.task]! : saved;
          assert.equal(task.processId, target); assert.notEqual(target, '2'); assert.equal(task.stopped, 'STOP');
          execution.deliverSignal(signal, event.task ?? '0');
        }
      }
      assert.ok(stopped); assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, signal === 'CONT' ? [['child', target], ['exit', target], ['parent', '2']] : [['parent', '2']]);
      assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });
}

test('completed job receipts cannot claim the reserved shell or parent identity', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = ': & wait "$!"; :';
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const snapshot = execution.snapshot(), saved = JSON.parse(snapshot) as Snapshot;
      if (saved.jobs.length === 1 && saved.jobs[0]!.status !== null && !Object.keys(saved.tasks).length) {
        checked = true;
        for (const id of ['1', '2']) {
          const invalid = structuredClone(saved), previous = invalid.jobs[0]!.id; invalid.jobs[0]!.id = id;
          if (invalid.lastBackground === previous) invalid.lastBackground = id;
          if (invalid.currentJob === previous) invalid.currentJob = id;
          if (invalid.previousJob === previous) invalid.previousJob = id;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
