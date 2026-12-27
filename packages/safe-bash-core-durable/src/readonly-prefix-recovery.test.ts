import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const builtin of ['readonly', 'declare -r', 'declare -x']) for (const restore of [false, true]) test(`retained prefix arithmetic survives a signal: ${builtin}, restore=${restore}`, async () => {
  const source = `declare -i x=2; count=0; trap 'seen=$count; count=10' USR1; x=count++ ${builtin} x; printf '%s|%s|%s' "$x" "$count" "$seen"`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-integer-write' && event.expression === 'count++') { interrupted = true; execution.deliverSignal('USR1'); }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), builtin === 'readonly' ? '0|10|1' : '10|11|1');
  } finally { await fs.destroy(); }
});

test('retained declaration snapshots validate their value, write counter and assignment owner', async () => {
  const source = 'declare -i x=2; count=0; x=count++ declare -r x';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) { const event = await execution.step(); if (event.kind === 'before-integer-value' && event.expression === 'count++') break; }
    const snapshot = execution.snapshot();
    assert.equal(JSON.parse(snapshot).frames.at(-2).retaining.remaining, 2);
    for (const mutation of ['counter-zero', 'counter-three', 'value', 'source', 'assignment', 'owner']) {
      const state = JSON.parse(snapshot), frame = state.frames.at(-2);
      if (mutation === 'counter-zero') frame.retaining.remaining = 0;
      if (mutation === 'counter-three') frame.retaining.remaining = 3;
      if (mutation === 'value') frame.retaining.value = 'other++';
      if (mutation === 'source') frame.integer.source = {};
      if (mutation === 'assignment') delete frame.assignments.x;
      if (mutation === 'owner') { state.frames[0].retaining = frame.retaining; delete frame.retaining; }
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    await restored.run();
    const state = JSON.parse(restored.snapshot());
    assert.equal(state.variables.x, '1'); assert.equal(state.variables.count, '2');
  } finally { await fs.destroy(); }
});

test('retaining a temporary value does not reset arithmetic limits after the first write', async () => {
  const source = 'declare -i x=2; count=0; x=count++ declare -r x';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) { const event = await execution.step(); if (event.kind === 'before-integer-write' && event.expression === 'count++') break; }
    const state = JSON.parse(execution.snapshot()); state.limits.maxArithmeticSteps = state.arithmeticSteps;
    const restored = DurableExecution.restore(source, JSON.stringify(state), { fs, commands, limits: { maxArithmeticSteps: 1000000 } });
    assert.equal(JSON.parse(restored.snapshot()).limits.maxArithmeticSteps, state.arithmeticSteps);
    await assert.rejects(restored.run(), /arithmetic.*limit/i);
    assert.equal(state.variables.count, '1');
  } finally { await fs.destroy(); }
});

test('a signal can protect the retained destination before the prepared write', async () => {
  const source = 'declare -i x=2; count=0; trap "readonly x" USR1; x=count++ declare -r x; printf "%s|%s" "$x" "$count"';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-integer-write' && event.expression === 'count++') { interrupted = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '2|1');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'x: readonly variable\n');
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});
