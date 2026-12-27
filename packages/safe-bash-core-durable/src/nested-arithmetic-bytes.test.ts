import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": [122, 101, 114, 111, 61, 48, 59, 32, 110, 101, 115, 116, 101, 100, 61, 40, 49, 32, 50, 32, 51, 41, 59, 32, 112, 114, 105, 110, 116, 102, 32, 34, 37, 115, 34, 32, 34, 36, 40, 40, 32, 110, 101, 115, 116, 101, 100, 91, 39, 255, 39, 93, 32, 41, 41, 34], "stdout": [], "stderr": [39, 255, 39, 58, 32, 115, 121, 110, 116, 97, 120, 32, 101, 114, 114, 111, 114, 58, 32, 111, 112, 101, 114, 97, 110, 100, 32, 101, 120, 112, 101, 99, 116, 101, 100, 32, 40, 101, 114, 114, 111, 114, 32, 116, 111, 107, 101, 110, 32, 105, 115, 32, 34, 39, 255, 39, 34, 41, 10], "status": 1},
  {"source": [122, 101, 114, 111, 61, 48, 59, 32, 110, 101, 115, 116, 101, 100, 61, 40, 49, 32, 50, 32, 51, 41, 59, 32, 112, 114, 105, 110, 116, 102, 32, 34, 37, 115, 34, 32, 34, 36, 40, 40, 32, 110, 101, 115, 116, 101, 100, 91, 39, 255, 39, 93, 43, 36, 122, 101, 114, 111, 32, 41, 41, 34], "stdout": [], "stderr": [255, 58, 32, 115, 121, 110, 116, 97, 120, 32, 101, 114, 114, 111, 114, 58, 32, 111, 112, 101, 114, 97, 110, 100, 32, 101, 120, 112, 101, 99, 116, 101, 100, 32, 40, 101, 114, 114, 111, 114, 32, 116, 111, 107, 101, 110, 32, 105, 115, 32, 34, 255, 34, 41, 10], "status": 1},
  {"source": [122, 101, 114, 111, 61, 48, 59, 32, 110, 101, 115, 116, 101, 100, 61, 40, 49, 32, 50, 32, 51, 41, 59, 32, 112, 114, 105, 110, 116, 102, 32, 34, 37, 115, 34, 32, 34, 36, 40, 40, 32, 110, 101, 115, 116, 101, 100, 91, 34, 255, 34, 93, 32, 41, 41, 34], "stdout": [], "stderr": [255, 58, 32, 115, 121, 110, 116, 97, 120, 32, 101, 114, 114, 111, 114, 58, 32, 111, 112, 101, 114, 97, 110, 100, 32, 101, 120, 112, 101, 99, 116, 101, 100, 32, 40, 101, 114, 114, 111, 114, 32, 116, 111, 107, 101, 110, 32, 105, 115, 32, 34, 255, 34, 41, 10], "status": 1},
  {"source": [122, 101, 114, 111, 61, 48, 59, 32, 100, 101, 99, 108, 97, 114, 101, 32, 45, 65, 32, 110, 101, 115, 116, 101, 100, 61, 40, 91, 36, 39, 92, 120, 102, 102, 39, 93, 61, 51, 41, 59, 32, 112, 114, 105, 110, 116, 102, 32, 34, 37, 115, 34, 32, 34, 36, 40, 40, 32, 110, 101, 115, 116, 101, 100, 91, 39, 255, 39, 93, 32, 41, 41, 34], "stdout": [51], "stderr": [], "status": 0},
  {"source": [122, 101, 114, 111, 61, 48, 59, 32, 100, 101, 99, 108, 97, 114, 101, 32, 45, 65, 32, 110, 101, 115, 116, 101, 100, 61, 40, 91, 36, 39, 92, 120, 102, 102, 39, 93, 61, 51, 41, 59, 32, 112, 114, 105, 110, 116, 102, 32, 34, 37, 115, 34, 32, 34, 36, 40, 40, 32, 110, 101, 115, 116, 101, 100, 91, 39, 255, 39, 93, 43, 36, 122, 101, 114, 111, 32, 41, 41, 34], "stdout": [51], "stderr": [], "status": 0},
  {"source": [122, 101, 114, 111, 61, 48, 59, 32, 100, 101, 99, 108, 97, 114, 101, 32, 45, 65, 32, 110, 101, 115, 116, 101, 100, 61, 40, 91, 36, 39, 92, 120, 102, 102, 39, 93, 61, 51, 41, 59, 32, 112, 114, 105, 110, 116, 102, 32, 34, 37, 115, 34, 32, 34, 36, 40, 40, 32, 110, 101, 115, 116, 101, 100, 91, 34, 255, 34, 93, 32, 41, 41, 34], "stdout": [51], "stderr": [], "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`nested arithmetic byte quoting ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(Uint8Array.from(fixture.source), { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(Uint8Array.from(fixture.source), execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(Array.from(execution.result.stdout), fixture.stdout);
    assert.deepEqual(Array.from(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
