import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const enabled of [false, true]) test(`local inheritance uses the option after the declaration pause, initially ${enabled}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=outer; shopt -${enabled ? 's' : 'u'} localvar_inherit; trap 'shopt -${enabled ? 'u' : 's'} localvar_inherit' USR1; f(){ local x; record "${'${x-unset}'}"; }; f; record "$x"`;
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-declaration' && event.name === 'local' && !sent) { sent = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(sent); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[enabled ? 'unset' : 'outer'], ['outer']]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const body of ['(:)', 'value=$(:)', ': | :', ': & wait']) test(`local inheritance option validates every saved environment: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'shopt -s localvar_inherit; ' + body;
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
      for (const invalid of [0, null, 'true']) {
        const changed = structuredClone(saved); changed.localvar_inherit = invalid;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
      }
      const parent = saved.frames.find((frame: { saved?: object }) => frame.saved)?.saved;
      const child = Object.values(saved.tasks)[0] as { localvar_inherit: boolean } | undefined;
      if (parent || child) {
        checked = true; delete (parent ?? child).localvar_inherit;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
