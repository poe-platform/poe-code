import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash stdin/script behavior. Logical child IDs replace native process IDs.
const fixtures = [
  { source: 'set -u; record "$!"', rows: [], stderr: '$!: unbound variable\n', status: 127 },
  { source: 'set -u; record "${!}"', rows: [], stderr: '!: unbound variable\n', status: 127 },
  { source: 'set -u; record "${#!}"', rows: [['0']], stderr: '', status: 0 },
  { source: 'record "${!:=4}"', rows: [], stderr: '$!: cannot assign in this way\n', status: 1 },
  { source: 'record "${!=4}"', rows: [], stderr: '$!: cannot assign in this way\n', status: 1 },
  { source: ':; record "${!?}"', rows: [['bash']], stderr: '', status: 0 },
  { source: 'set -- one two; false; record "${!?}"', rows: [['one']], stderr: '', status: 0 },
  { source: ': & record "${!#}"; wait', rows: [['bash']], stderr: '', status: 0 },
  { source: 'set -u; : & record "$!" "${!}" "${#!}"; wait', rows: [["3","3","1"]], stderr: '', status: 0 },
];
for (const fixture of fixtures) test('last-background parameter and status indirection: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
    const commands = new CommandRegistry([
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
      { name: 'false', execute: () => ({ exitCode: 1 }) },
    ]);
    let execution = new DurableExecution(fixture.source, { commands, fs, argv0: 'bash' });
    try {
      for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { commands, fs, argv0: 'bash', invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
      assert.deepEqual(rows, fixture.rows); assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    } finally { await fs.destroy(); }
  }
});

test('a pending missing-background decision survives a signal that starts a child', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'trap ": &" USR1; set -u; : "$!"';
  let execution = new DurableExecution(source, { commands, fs });
  let delivered = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-unbound-variable' && !delivered) {
        assert.equal(event.name, '$!'); delivered = true;
        const invalid = JSON.parse(execution.snapshot()) as Snapshot;
        const frame = invalid.frames.at(-1)!; assert.equal(frame.kind, 'unbound');
        if (frame.kind === 'unbound') frame.name = '!';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { commands, fs }), /Invalid/);
        execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(delivered, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 127); assert.equal(new TextDecoder().decode(execution.result.stderr), '$!: unbound variable\n');
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).lastBackground, "3");
  } finally { await fs.destroy(); }
});
