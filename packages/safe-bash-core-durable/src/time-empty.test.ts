import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostic source prefixes are omitted.
const cases = [
  {
    "source": "TIMEFORMAT=elapsed; false; time; printf \"%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"",
    "stdout": "0:0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; false; time !; printf \"%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"",
    "stdout": "1:0",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; false; time -p; printf \"%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"",
    "stdout": "0:0",
    "stderr": "real 0.00\nuser 0.00\nsys 0.00\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; false; time { :; }; printf \"%s:%s\" \"$?\" \"${PIPESTATUS[*]}\"",
    "stdout": "0:0",
    "stderr": "elapsed\n",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`empty timing ${index}, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1000000);
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

test('an empty timer publishes its pipeline status before the report boundary', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], commands = new CommandRegistry([
    { name: 'false', execute: () => ({ exitCode: 1 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `TIMEFORMAT=elapsed; trap 'record "${'${PIPESTATUS[*]}'}"' USR1; false; time`;
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-time-report') { execution.deliverSignal('USR1'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(sent); assert.deepEqual(rows, [['0']]);
  } finally { await fs.destroy(); }
});
