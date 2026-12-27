import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('inherited declarations retain their option and copy the binding after the pause boundary', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=outer; trap 'x=signal' USR1; f(){ local -I x; record "$x"; x=local; }; f; record "$x"`;
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-declaration' && event.name === 'local' && !sent) {
        const saved = JSON.parse(execution.snapshot());
        assert.equal(saved.frames.at(-1).inherit, true);
        saved.frames.at(-1).inherit = false;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
        execution.deliverSignal('USR1'); sent = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(sent); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['signal'], ['signal']]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const name of ['BASHPID', 'LINENO', 'BASH_SUBSHELL']) test(`unset inherited ${name} retains validated special behavior`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `f(){ local -I ${name}; unset ${name}; :; ${name}=7; }; f`;
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
      if (saved.variables[name]?.unassigned) {
        checked = true;
        for (const unassigned of [false, 0, null, 'true']) {
          const invalid = structuredClone(saved); invalid.variables[name].unassigned = unassigned;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /snapshot/i);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
