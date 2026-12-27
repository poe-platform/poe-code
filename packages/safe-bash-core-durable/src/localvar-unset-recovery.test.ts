import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const enabled of [false, true]) test(`outer-local unset uses the option after the command pause, initially ${enabled}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=global; shopt -${enabled ? 's' : 'u'} localvar_unset; trap 'shopt -${enabled ? 'u' : 's'} localvar_unset' USR1; f(){ local x=outer; g; record "${'${x-unset}'}"; }; g(){ unset x; record "${'${x-unset}'}"; }; f; record "$x"`;
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-command' && event.offset === source.indexOf('unset x;') && !sent) { sent = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(sent); assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [[enabled ? 'global' : 'unset'], [enabled ? 'global' : 'unset'], ['global']]); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const body of ['(:)', 'value=$(:)', ': | :', ': & wait']) test(`outer-local unset option validates every saved environment: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = 'shopt -s localvar_unset; ' + body;
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
      for (const invalid of [0, null, 'true']) {
        const changed = structuredClone(saved); changed.localvar_unset = invalid;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
      }
      const parent = saved.frames.find((frame: { saved?: object }) => frame.saved)?.saved;
      const child = Object.values(saved.tasks)[0] as { localvar_unset: boolean } | undefined;
      if (parent || child) {
        checked = true; delete (parent ?? child).localvar_unset;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});

for (const child of ['(g; :)', 'value=$(g; :)']) test(`removed outer bindings validate their child owner: ${child}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = `x=global; f(){ local x=outer; ${child}; }; g(){ unset x; }; f`;
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
      const index = saved.frames.findIndex((frame: { removedLocals?: unknown[] }) => frame.removedLocals);
      if (index >= 0 && !checked) {
        checked = true;
        const mutations = [
          (frame: typeof saved.frames[number]) => { frame.removedLocals = []; },
          (frame: typeof saved.frames[number]) => { frame.removedLocals.push(frame.removedLocals[0]); },
          (frame: typeof saved.frames[number]) => { frame.removedLocals[0].index = index; },
          (frame: typeof saved.frames[number]) => { frame.removedLocals[0].index = 0; },
          (frame: typeof saved.frames[number]) => { frame.removedLocals[0].name = 'invalid-name'; },
          (frame: typeof saved.frames[number]) => { delete frame.removedLocals[0].binding.exported; },
          (frame: typeof saved.frames[number]) => { frame.removedLocals[0].binding.value = { kind: 'unknown' }; },
        ];
        for (const mutate of mutations) {
          const changed = structuredClone(saved); mutate(changed.frames[index]);
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands }), /snapshot/i);
        }
      }
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished');
    assert.equal(JSON.parse(execution.snapshot()).variables.x, 'global');
  } finally { await fs.destroy(); }
});
