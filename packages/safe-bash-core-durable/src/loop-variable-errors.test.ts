import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';
// Recorded Bash results omit invocation-specific diagnostic prefixes.
const cases = [
  {"source": "printf before; for 1 in a; do printf body; done; printf after", "stdout": [98, 101, 102, 111, 114, 101, 97, 102, 116, 101, 114], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "printf before; for a-b in a; do printf body; done; printf after", "stdout": [98, 101, 102, 111, 114, 101, 97, 102, 116, 101, 114], "stderr": "`a-b': not a valid identifier\n", "status": 0},
  {"source": "printf before; for \"x\" in a; do printf body; done; printf after", "stdout": [98, 101, 102, 111, 114, 101, 97, 102, 116, 101, 114], "stderr": "`\"x\"': not a valid identifier\n", "status": 0},
  {"source": "printf before; for 'x' in a; do printf body; done; printf after", "stdout": [98, 101, 102, 111, 114, 101, 97, 102, 116, 101, 114], "stderr": "`'x'': not a valid identifier\n", "status": 0},
  {"source": "printf before; for $x in a; do printf body; done; printf after", "stdout": [98, 101, 102, 111, 114, 101, 97, 102, 116, 101, 114], "stderr": "`$x': not a valid identifier\n", "status": 0},
  {"source": "printf before; select 1 in a; do printf body; break; done; printf after", "stdout": [98, 101, 102, 111, 114, 101, 97, 102, 116, 101, 114], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "printf before; for x[1] in a; do printf body; done; printf after", "stdout": [98, 101, 102, 111, 114, 101, 97, 102, 116, 101, 114], "stderr": "`x[1]': not a valid identifier\n", "status": 0},
  {"source": "for 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 49], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "set -e; for 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 49], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "! for 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 48], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "false && for 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 49], "stderr": "", "status": 0},
  {"source": "select 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 49], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "set -e; select 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 49], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "! select 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 48], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "false && select 1 in $(printf side >&2; printf item); do printf body; break; done; printf \":%s\" \"$?\"", "stdout": [58, 49], "stderr": "", "status": 0},
  {"source": "for $(printf side >&2) in a; do printf body; done; printf after", "stdout": [97, 102, 116, 101, 114], "stderr": "`$(printf side 1>&2)': not a valid identifier\n", "status": 0},
  {"source": "for a\\ b in a; do printf body; done; printf after", "stdout": [97, 102, 116, 101, 114], "stderr": "`a\\ b': not a valid identifier\n", "status": 0},
  {"source": "for x$(printf side >&2) in a; do printf body; done; printf after", "stdout": [97, 102, 116, 101, 114], "stderr": "`x$(printf side 1>&2)': not a valid identifier\n", "status": 0},
  {"source": "f() { for 1 in a; do printf body; done; }; f; printf ':%s' \"$?\"", "stdout": [58, 49], "stderr": "`1': not a valid identifier\n", "status": 0},
  {"source": "x='$(for 1 in a; do printf body; done)'; printf '<%s>' \"${x@P}\"", "stdout": [60, 62], "stderr": "`1': not a valid identifier\n", "status": 0},
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`loop variable failure ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, stdin: '1\n' });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(Array.from(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});

const byteCases = [
  {"source": [102, 111, 114, 32, 255, 32, 105, 110, 32, 97, 59, 32, 100, 111, 32, 112, 114, 105, 110, 116, 102, 32, 98, 111, 100, 121, 59, 32, 100, 111, 110, 101, 59, 32, 112, 114, 105, 110, 116, 102, 32, 97, 102, 116, 101, 114], "stdout": [97, 102, 116, 101, 114], "stderr": [96, 255, 39, 58, 32, 110, 111, 116, 32, 97, 32, 118, 97, 108, 105, 100, 32, 105, 100, 101, 110, 116, 105, 102, 105, 101, 114, 10], "status": 0},
  {"source": [102, 40, 41, 32, 123, 32, 102, 111, 114, 32, 255, 32, 105, 110, 32, 97, 59, 32, 100, 111, 32, 58, 59, 32, 100, 111, 110, 101, 59, 32, 125, 59, 32, 100, 101, 99, 108, 97, 114, 101, 32, 45, 102, 32, 102], "stdout": [102, 32, 40, 41, 32, 10, 123, 32, 10, 32, 32, 32, 32, 102, 111, 114, 32, 255, 32, 105, 110, 32, 97, 59, 10, 32, 32, 32, 32, 100, 111, 10, 32, 32, 32, 32, 32, 32, 32, 32, 58, 59, 10, 32, 32, 32, 32, 100, 111, 110, 101, 10, 125, 10], "stderr": [], "status": 0},
];
for (const fixture of byteCases) test('loop variable failures and definitions preserve raw bytes', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = Uint8Array.from(fixture.source);
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(Array.from(execution.result.stdout), fixture.stdout);
    assert.deepEqual(Array.from(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
