import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. Native reference commands are never run in tests.
const cases = [
  {"source": "arr=(old); : {arr[(1+1)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "arr=(old); : {arr[nested[(1+1)]]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "arr=(old); : {arr[1 + 1]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1\t+\t1]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1; : 2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1| : 2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1& : 2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1&& : 2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1|| : 2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1<2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1>2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[\"(1+1)\"]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr['(1+1)']}<<< text; declare -p arr", "stdout": "", "stderr": "'(1+1)': syntax error: operand expected (error token is \"'(1+1)'\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[\\(1+1\\)]}<<< text; declare -p arr", "stdout": "", "stderr": "\\(1+1\\): syntax error: operand expected (error token is \"\\(1+1\\)\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[\"1 + 1\"]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1\\ +\\ 1]}<<< text; declare -p arr", "stdout": "", "stderr": "1\\ +\\ 1: syntax error: invalid arithmetic operator (error token is \"\\ +\\ 1\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[$(printf 2)]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[$((1+1))]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[${x:-2}]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[nested[\"(1+1)\"]]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[(1+1)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "declare -A arr=([slot]=old); : {arr[nested[(1+1)]]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "declare -A arr=([slot]=old); : {arr[1 + 1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1\t+\t1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1; : 2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1| : 2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1& : 2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1&& : 2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1|| : 2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1<2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1>2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[\"(1+1)\"]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"(1+1)\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr['(1+1)']}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"(1+1)\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[\\(1+1\\)]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"(1+1)\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[\"1 + 1\"]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"1 + 1\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1\\ +\\ 1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"1 + 1\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[$(printf 2)]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[$((1+1))]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[${x:-2}]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[nested[\"(1+1)\"]]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"nested[(1+1)]\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[ 1]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1 ]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1\n: 2]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[nested[1 + 1]]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[$((1 + 1))]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[$(printf '%s' 2)]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[\"${x:-1 + 1}\"]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[${x:-1 + 1}]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr['1 + 1']}<<< text; declare -p arr", "stdout": "", "stderr": "'1 + 1': syntax error: operand expected (error token is \"'1 + 1'\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[$'1 + 1']}<<< text; declare -p arr", "stdout": "", "stderr": "'1 + 1': syntax error: operand expected (error token is \"'1 + 1'\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[(1 + 1)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "arr=(old); : {arr[\\n]}<<< text; declare -p arr", "stdout": "", "stderr": "\\n: syntax error: operand expected (error token is \"\\n\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[1\\\n+1]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[1\\\n +1]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"old\")\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[ 1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1 ]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1\n: 2]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[nested[1 + 1]]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[$((1 + 1))]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[$(printf '%s' 2)]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [2]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[\"${x:-1 + 1}\"]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"1 + 1\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[${x:-1 + 1}]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"1 + 1\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr['1 + 1']}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"1 + 1\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[$'1 + 1']}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"1 + 1\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[(1 + 1)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "declare -A arr=([slot]=old); : {arr[\\n]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [n]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1\\\n+1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [1+1]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1\\\n +1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "arr=(old); : {arr[@(a|b)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "shopt -s extglob\narr=(old); : {arr[@(a|b)]}<<< text; declare -p arr", "stdout": "", "stderr": "@(a|b): syntax error: operand expected (error token is \"@(a|b)\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[@((a)|b)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "shopt -s extglob\narr=(old); : {arr[@((a)|b)]}<<< text; declare -p arr", "stdout": "", "stderr": "@((a)|b): syntax error: operand expected (error token is \"@((a)|b)\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[?(a b)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "shopt -s extglob\narr=(old); : {arr[?(a b)]}<<< text; declare -p arr", "stdout": "", "stderr": "?(a b): syntax error: operand expected (error token is \"?(a b)\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[1\r+1]}<<< text; declare -p arr", "stdout": "", "stderr": "1\r+1: syntax error: invalid arithmetic operator (error token is \"\r+1\")\n", "status": 1, "syntax": false},
  {"source": "arr=(old); : {arr[1\u000b+1]}<<< text; declare -p arr", "stdout": "", "stderr": "1\u000b+1: syntax error: invalid arithmetic operator (error token is \"\u000b+1\")\n", "status": 1, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[@(a|b)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "shopt -s extglob\ndeclare -A arr=([slot]=old); : {arr[@(a|b)]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"@(a|b)\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[@((a)|b)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "shopt -s extglob\ndeclare -A arr=([slot]=old); : {arr[@((a)|b)]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"@((a)|b)\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[?(a b)]}<<< text; declare -p arr", "stdout": "", "stderr": "", "status": 2, "syntax": true},
  {"source": "shopt -s extglob\ndeclare -A arr=([slot]=old); : {arr[?(a b)]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [\"?(a b)\"]=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1\r+1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [$'1\\r+1']=\"10\" )\n", "stderr": "", "status": 0, "syntax": false},
  {"source": "declare -A arr=([slot]=old); : {arr[1\u000b+1]}<<< text; declare -p arr", "stdout": "declare -A arr=([slot]=\"old\" [$'1\\v+1']=\"10\" )\n", "stderr": "", "status": 0, "syntax": false}
];

for (const fixture of cases) for (const restore of [false, true]) test(`descriptor lexical boundaries: restore=${restore}, ${fixture.source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/2]}', new TextEncoder().encode('input'));
    if (fixture.syntax) {
      assert.throws(() => new DurableExecution(fixture.source, { fs, commands }), SyntaxError);
      return;
    }
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
