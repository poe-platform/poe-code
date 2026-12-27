import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Bash stdin/script reference results. The command named external stands for /usr/bin/true.
const fixtures = [
  { source: '{ exit 7; } & wait %-; printf "$?"', output: '7\n', diagnostic: '' },
  { source: '{ exit 7; } & wait %1; wait %1; printf "$?"', output: '7\n', diagnostic: '' },
  { source: '{ exit 7; } & wait %%; printf "$?"; wait %%; printf "$?"', output: '7\n7\n', diagnostic: '' },
  { source: '{ exit 7; } & wait %1; :; wait %1; printf "$?"', output: '7\n', diagnostic: '' },
  { source: '{ exit 3; } & { exit 7; } & wait %+; wait %-; printf "$?"', output: '3\n', diagnostic: '' },
  { source: '{ exit 3; } & { exit 7; } & wait %-; printf "$?"; wait %-; printf "$?"', output: '3\n3\n', diagnostic: '' },
  { source: '{ exit 3; } & { exit 7; } & wait %-; for x in once; do wait %-; printf "$?"; done', output: '3\n', diagnostic: '' },
  { source: '{ exit 7; } & child=$!; wait "$child"; wait -n "$child"; printf "$?"; wait -n "$child"; printf "$?"', output: '127\n127\n', diagnostic: '' },
  { source: '{ exit 7; } & child=$!; wait "$child"; wait -n %1; printf "$?"; wait %1; printf "$?"', output: '127\n7\n', diagnostic: '' },
  { source: '{ exit 7; } & child=$!; wait -n "$child"; wait %1; printf "$?"; wait "$child"; printf "$?"', output: '127\n7\n', diagnostic: 'wait: %1: no such job\n' },
  { source: '{ exit 7; } & child=$!; wait "$child"; external; wait %1; printf "$?"; wait "$child"; printf "$?"', output: '127\n7\n', diagnostic: 'wait: %1: no such job\n' },
  { source: '{ exit 7; } & child=$!; wait "$child"; : & wait %1; printf "$?"; wait %2; printf "$?"; wait "$child"; printf "$?"', output: '0\n127\n7\n', diagnostic: 'wait: %2: no such job\n' },
  { source: '{ exit 7; } & wait %1; ( : ); wait %1; printf "$?"', output: '127\n', diagnostic: 'wait: %1: no such job\n' },
  { source: '{ exit 7; } & wait %1; value=$( : ); wait %1; printf "$?"', output: '127\n', diagnostic: 'wait: %1: no such job\n' },
  { source: '{ exit 7; } & wait %1; : | :; wait %1; printf "$?"', output: '127\n', diagnostic: 'wait: %1: no such job\n' },
  { source: '{ exit 7; } & wait %1; absentCommand; wait %1; printf "$?"', output: '127\n', diagnostic: 'absentCommand: command not found\nwait: %1: no such job\n' },
];
for (const fixture of fixtures) test('job-selector visibility: ' + fixture.source, async () => {
  for (const restore of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const commands = new CommandRegistry([
      { name: 'external', execute: () => ({ exitCode: 0 }) },
      { name: 'printf', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(':') + '\n')); return { exitCode: 0 }; } },
    ]);
    let execution = new DurableExecution(fixture.source, { commands, fs });
    try {
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.output);
      assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.diagnostic);
    } finally { await fs.destroy(); }
  }
});
