import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results use explicit seeds so reference output is repeatable.
const cases = [
  {"source": "RANDOM=1; declare +i RANDOM; f() { local -I RANDOM; RANDOM=abc; printf \"%s|%s|\" \"$RANDOM\" \"$RANDOM\"; }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "20814|24386|149|25587", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; f() { local -I RANDOM; printf \"%s|%s|\" \"${RANDOM@a}\" \"$RANDOM\"; }; f; printf \"%s\" \"$RANDOM\"", "stdout": "i|29673|10638", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; RANDOM[1]=abc; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"13983\" [1]=\"0\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; : \"$RANDOM\"; RANDOM[1]=abc; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"29619\" [1]=\"0\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; printf -v 'RANDOM[1]' abc; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"13983\" [1]=\"0\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; read -a RANDOM <<< \"abc 1+2\"; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"0\" [1]=\"3\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; declare -a RANDOM; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"13983\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; : \"$RANDOM\"; declare -a RANDOM; declare -p RANDOM", "stdout": "declare -ai RANDOM=([0]=\"29619\")\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; f() { local -I RANDOM; }; f; declare -p RANDOM", "stdout": "declare -i RANDOM=\"2269\"\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; f() { local -I RANDOM; ((RANDOM=2)); }; f; printf \"%s|%s\" \"$RANDOM\" \"$RANDOM\"", "stdout": "846|21582", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; : \"$RANDOM\"; unset RANDOM; RANDOM=xyz; declare -p RANDOM", "stdout": "declare -- RANDOM=\"xyz\"\n", "stderr": "", "status": 0},
  {"source": "RANDOM=1; declare +i RANDOM; declare -A RANDOM; declare -p RANDOM", "stdout": "declare -Ai RANDOM=([0]=\"13983\" )\n", "stderr": "", "status": 0}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`RANDOM attributes ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, argv0: 'bash' });
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});
