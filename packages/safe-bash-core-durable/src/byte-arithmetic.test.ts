import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('raw arithmetic operands retain earlier assignments, shell failure status and EXIT cleanup through restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[][], number][] = [
    [`x=$'\\xff'; ((a=3,x)); record "$a" "$?"`, [['3','1']], 0],
    [`x=$'\\xff'; trap 'record "$a" "$?"' EXIT; record "$((a=3,x))"; record bad`, [['3','1']], 1],
    [`x=$'\\xff'; ((a=3,$x)); record "$a" "$?"`, [['3','1']], 0],
    [`x=$'\\xff'; for ((i=1,x; i<2; i++)); do record bad; done; record "$i" "$?"`, [['1','1']], 0],
  ];
  try {
    for (const [source, expected, status] of fixtures) {
      rows.length = 0;
      let errors = 0, assignments = 0, execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'before-arithmetic-assignment') assignments++;
        if (event.kind === 'before-arithmetic-error') { errors++; assert.ok(Array.isArray(event.message)); assert.ok(event.message.includes(255)); }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished', source); assert.equal(execution.result.exitCode, status, source);
      assert.deepEqual(rows, expected, source); assert.equal(errors, 1); assert.equal(assignments, 1);
      assert.ok(execution.result.stderr.includes(255));
    }
  } finally { await fs.destroy(); }
});

test('raw arithmetic source and error events are detached and forged arithmetic byte identities reject', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const encoder = new TextEncoder();
  try {
    for (const pipeline of [false, true]) {
      rows.length = 0;
      const source = new Uint8Array([...encoder.encode('set -o pipefail; ((a=3,'), 255,
        ...encoder.encode('))' + (pipeline ? ' | :' : '') + '; record "$a" "$?"')]);
      let execution = new DurableExecution(source, { fs, commands }), errors = 0, expressions = 0;
      for (let count = 0; count < 130 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'before-arithmetic') { assert.ok(Array.isArray(event.expression)); event.expression.fill(0); expressions++; }
        if (event.kind === 'before-arithmetic-error') {
          assert.ok(Array.isArray(event.message)); event.message.fill(0); errors++;
          for (const mutation of ['invalid', 'noncanonical', 'identity', 'message']) {
            const state = JSON.parse(execution.snapshot()) as Snapshot;
            const task = [state, ...Object.values(state.tasks)].find(task => task.frames.some(frame => frame.kind === 'arithmetic' && frame.phase === 'error'))!;
            const frame = task.frames.find(frame => frame.kind === 'arithmetic' && frame.phase === 'error')!;
            assert.equal(frame.kind, 'arithmetic');
            if (mutation === 'message') frame.evaluation!.error!.message = [65];
            else frame.evaluation!.sources[0] = mutation === 'invalid' ? [256] : mutation === 'noncanonical' ? [65] : [254];
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
          }
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(errors, 1); assert.equal(expressions, 1);
      assert.deepEqual(rows, [[pipeline ? '' : '3', '1']]); assert.ok(execution.result.stderr.includes(255));
    }
  } finally { await fs.destroy(); }
});

test('short-circuited arithmetic variable reads do not evaluate their raw source', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=$'\\xff'; ((1||x)); record "$?"; ((0&&x)); record "$?"; record "$((1?5:x))"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 130 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'],['1'],['5']]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
