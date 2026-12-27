import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "x=2; printf \"%s\\n\" \"$(( 1 + 1 ))\"", "stdout": "2\n", "stderr": "", "status": 0},
  {"source": "x=2; printf \"%s\\n\" \"$(( 1\t+\t1 ))\"", "stdout": "2\n", "stderr": "", "status": 0},
  {"source": "x=2; printf \"%s\\n\" \"$(( 1\n+\n1 ))\"", "stdout": "2\n", "stderr": "", "status": 0},
  {"source": "x=2; printf \"%s\\n\" \"$(( 1\r+1 ))\"", "stdout": "", "stderr": "1\r+1 : syntax error: invalid arithmetic operator (error token is \"\r+1 \")\n", "status": 1},
  {"source": "x=2; printf \"%s\\n\" \"$(( \r1 ))\"", "stdout": "", "stderr": "\r1 : syntax error: operand expected (error token is \"\r1 \")\n", "status": 1},
  {"source": "x=2; printf \"%s\\n\" \"$(( 1\r ))\"", "stdout": "", "stderr": "1\r : syntax error: invalid arithmetic operator (error token is \"\r \")\n", "status": 1},
  {"source": "x=2; printf \"%s\\n\" \"$(( ++\rx ))\"", "stdout": "", "stderr": "++\rx : syntax error: operand expected (error token is \"\rx \")\n", "status": 1},
  {"source": "x=2; printf \"%s\\n\" \"$(( --\rx ))\"", "stdout": "", "stderr": "--\rx : syntax error: operand expected (error token is \"\rx \")\n", "status": 1},
  {"source": "x=2; printf \"%s\\n\" \"$(( x\r+1 ))\"", "stdout": "", "stderr": "x\r+1 : syntax error: invalid arithmetic operator (error token is \"\r+1 \")\n", "status": 1},
  {"source": "x=2; printf \"%s\\n\" \"$(( 1\u000b+1 ))\"", "stdout": "", "stderr": "1\u000b+1 : syntax error: invalid arithmetic operator (error token is \"\u000b+1 \")\n", "status": 1},
  {"source": "x=2; printf \"%s\\n\" \"$(( 1\f+1 ))\"", "stdout": "", "stderr": "1\f+1 : syntax error: invalid arithmetic operator (error token is \"\f+1 \")\n", "status": 1}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`arithmetic control characters ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' }, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(typeof fixture.stdout === 'string' ? new TextDecoder().decode(execution.result.stdout) : Array.from(execution.result.stdout), fixture.stdout, fixture.source);
    assert.deepEqual(typeof fixture.stderr === 'string' ? new TextDecoder().decode(execution.result.stderr) : Array.from(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});
