import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const source of ['BASH_SUBSHELL=8; ( : )', 'f(){ local BASH_SUBSHELL=3; :; }; f', ': & wait'])
  test('subshell depth snapshots validate current and saved environments: ' + source, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    const execution = new DurableExecution(source, { fs, commands });
    try {
      for (let index = 0; index < 100; index++) {
        const event = await execution.step();
        const saved = JSON.parse(execution.snapshot()) as Snapshot;
        for (const value of [undefined, null, '0', 0.5, -2147483649, 2147483648]) {
          const invalid = structuredClone(saved) as unknown as Record<string, unknown>;
          invalid.subshellLevel = value;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/);
        }
        for (const value of ['-0', '01', '1.5', '-2147483649', '2147483648', 0]) {
          const invalid = structuredClone(saved);
          invalid.variables.BASH_SUBSHELL = { kind: 'subshell', value, level: 0 } as Snapshot['variables'][string];
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/);
        }
        const foreign = structuredClone(saved);
        foreign.variables.other = { kind: 'subshell', value: '0', level: 0 };
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(foreign), { fs, commands }), /Invalid/);
        const nested = structuredClone(saved), environments = [nested, ...Object.values(nested.tasks), ...nested.frames.flatMap(frame => 'saved' in frame && frame.saved ? [frame.saved] : [])];
        for (const environment of environments) {
          const original = environment.subshellLevel; environment.subshellLevel = 2147483648;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(nested), { fs, commands }), /Invalid/);
          environment.subshellLevel = original;
        }
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
    } finally { await fs.destroy(); }
  });

test('live pause at subshell entry keeps the parent depth until resume and exports the child depth once', async () => {
  const fs = createMemoryFuseFileSystem(), reached = Promise.withResolvers<void>(), rows: unknown[] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([context.args, context.env.BASH_SUBSHELL]); return { exitCode: 0 }; } }]);
  const source = 'export BASH_SUBSHELL=8; (record "$BASH_SUBSHELL"); record "$BASH_SUBSHELL"';
  const execution = new DurableExecution(source, { fs, commands });
  const running = execution.run({ onBoundary: event => { if (event.kind === 'subshell-enter') { reached.resolve(); return 'pause'; } } });
  running.catch(error => reached.reject(error));
  try {
    await reached.promise; await execution.pause();
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).subshellLevel, 8); assert.deepEqual(rows, []);
    execution.resume(); await running;
    assert.deepEqual(rows, [[['9'], '9'], [['8'], '8']]);
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).subshellLevel, 8);
  } finally { if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const source of [': "$( : )" | :', '{ :; } | :']) test('pipeline depth markers reject malformed or completed expansion: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), checked = 0;
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step(), saved = JSON.parse(execution.snapshot()) as Snapshot;
      for (const [id, task] of Object.entries(saved.tasks)) for (const [index, frame] of task.frames.entries()) {
        if (frame.kind !== 'pipeline') continue;
        for (const expanding of [false, null, 1, 'true']) {
          const invalid = structuredClone(saved), target = invalid.tasks[id]!.frames[index]!;
          Object.assign(target, { expanding });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/); checked++;
        }
        const body = task.frames[index + 3 + Number(task.frames[index + 3]?.kind === 'redirect')];
        if (frame.phase !== 'body' || source.startsWith('{') && frame.index === 0 || body?.kind === 'simple' && body.phase === 'complete') {
          const invalid = structuredClone(saved);
          Object.assign(invalid.tasks[id]!.frames[index]!, { expanding: true });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid/); checked++;
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.ok(checked > 0); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
