import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('invalid trap signals preserve diagnostic bytes, install valid operands and return shell failure', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `trap 'record caught' USR1 $'\\xff' USR2 invalid; record "$?"; record first; record second`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 120 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[1] === 'first') execution.deliverSignal('USR1');
      if (event.kind === 'before-dispatch' && event.args[1] === 'second') execution.deliverSignal('USR2');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['1'], ['caught'], ['first'], ['caught'], ['second']]);
    const encoder = new TextEncoder();
    assert.deepEqual([...execution.result.stderr], [...encoder.encode('trap: '), 255,
      ...encoder.encode(': invalid signal specification\ntrap: invalid: invalid signal specification\n')]);
  } finally { await fs.destroy(); }
});

test('invalid trap diagnostics stream through bounded pipes without repeating installation or output', async () => {
  const fs = createMemoryFuseFileSystem();
  let copies = 0;
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    copies++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 };
  } }]);
  const source = `set -o pipefail; trap : $'\\xff' |& copy`;
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(copies, 1);
    const encoder = new TextEncoder();
    assert.deepEqual([...execution.result.stdout], [...encoder.encode('trap: '), 255, ...encoder.encode(': invalid signal specification\n')]);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('errexit sees invalid trap status after installing its valid EXIT operand', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -e; trap 'record "$?"' EXIT $'\\xff'; record bad`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.deepEqual(rows, [['1']]); assert.ok(execution.result.stderr.includes(255));
  } finally { await fs.destroy(); }
});
