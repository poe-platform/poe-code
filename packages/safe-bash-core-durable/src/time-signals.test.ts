import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostic source prefixes are omitted.
const cases = [
  {
    "source": "TIMEFORMAT=elapsed; time { kill -TERM \"$BASHPID\"; printf after; }",
    "stdout": "",
    "stderr": "",
    "status": 143
  },
  {
    "source": "TIMEFORMAT=elapsed; time { kill -KILL \"$BASHPID\"; printf after; }",
    "stdout": "",
    "stderr": "",
    "status": 137
  },
  {
    "source": "TIMEFORMAT=elapsed; trap 'exit 3' TERM; time { kill -TERM \"$BASHPID\"; printf after; }",
    "stdout": "",
    "stderr": "elapsed\n",
    "status": 3
  },
  {
    "source": "TIMEFORMAT=elapsed; trap 'exit 3' TERM; time { kill -KILL \"$BASHPID\"; printf after; }",
    "stdout": "",
    "stderr": "",
    "status": 137
  },
  {
    "source": "TIMEFORMAT=elapsed; trap 'printf trap' TERM; time { kill -TERM \"$BASHPID\"; printf after; }",
    "stdout": "trapafter",
    "stderr": "elapsed\n",
    "status": 0
  },
  {
    "source": "TIMEFORMAT=elapsed; trap 'printf trap' TERM; time { kill -KILL \"$BASHPID\"; printf after; }",
    "stdout": "",
    "stderr": "",
    "status": 137
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`timed signal ${index}, restore=${restore}`, async context => {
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
