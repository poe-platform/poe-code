import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old); trap 'printf ERR' ERR; ! : {fd}<<< text; printf after", "stdout": "after", "stderr": "fd: readonly variable\nfd: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old);set -e; trap 'printf ERR' ERR; ! : {fd}<<< text; printf after", "stdout": "", "stderr": "fd: readonly variable\n", "status": 1},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old);set -eE; trap 'printf ERR' ERR; ! : {fd}<<< text; printf after", "stdout": "", "stderr": "fd: readonly variable\n", "status": 1},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old); trap 'printf ERR' ERR; ! : {ref}<<< text; printf after", "stdout": "after", "stderr": "fd: readonly variable\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old);set -e; trap 'printf ERR' ERR; ! : {ref}<<< text; printf after", "stdout": "", "stderr": "fd: readonly variable\n", "status": 1},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old);set -eE; trap 'printf ERR' ERR; ! : {ref}<<< text; printf after", "stdout": "", "stderr": "fd: readonly variable\n", "status": 1},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old); trap 'printf ERR' ERR; ! : {arr[0]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\narr[0]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old);set -e; trap 'printf ERR' ERR; ! : {arr[0]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly fd=old; declare -n ref=fd; readonly -a arr=(old);set -eE; trap 'printf ERR' ERR; ! : {arr[0]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr=(old); declare -n ref='arr[0]';! : {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=(old); declare -n ref='arr[0]';! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=(old); declare -n ref='arr[0]';set -e;! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr=(old); declare -n ref='arr[0]';set -e;! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\n", "status": 0},
  {"source": "readonly -a arr=(old); declare -n ref='arr[0]';set -eE; trap 'printf ERR' ERR;! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr=(old); declare -n ref='arr[0]';set -eE; trap 'printf ERR' ERR;! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\n", "status": 0},
  {"source": "readonly -a arr; declare -n ref='arr[-1]';! : {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr; declare -n ref='arr[-1]';! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr; declare -n ref='arr[-1]';set -e;! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr; declare -n ref='arr[-1]';set -e;! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\n", "status": 0},
  {"source": "readonly -a arr; declare -n ref='arr[-1]';set -eE; trap 'printf ERR' ERR;! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr; declare -n ref='arr[-1]';set -eE; trap 'printf ERR' ERR;! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\n", "status": 0},
  {"source": "declare -Ar arr; declare -n ref='arr[\"\"]';! : {ref}<<< text; printf after", "stdout": "after", "stderr": "arr[\"\"]: bad array subscript\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "declare -Ar arr; declare -n ref='arr[\"\"]';! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr[\"\"]: bad array subscript\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "declare -Ar arr; declare -n ref='arr[\"\"]';set -e;! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr[\"\"]: bad array subscript\n", "status": 1},
  {"source": "declare -Ar arr; declare -n ref='arr[\"\"]';set -e;! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr[\"\"]: bad array subscript\n", "status": 0},
  {"source": "declare -Ar arr; declare -n ref='arr[\"\"]';set -eE; trap 'printf ERR' ERR;! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr[\"\"]: bad array subscript\n", "status": 1},
  {"source": "declare -Ar arr; declare -n ref='arr[\"\"]';set -eE; trap 'printf ERR' ERR;! {ref}<<< text; printf after", "stdout": "after", "stderr": "arr[\"\"]: bad array subscript\n", "status": 0},
  {"source": "readonly fd=old;! : {fd}<<< text; printf after", "stdout": "after", "stderr": "fd: readonly variable\nfd: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly fd=old;! {fd}<<< text; printf after", "stdout": "after", "stderr": "fd: readonly variable\nfd: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly fd=old;set -e;! : {fd}<<< text; printf after", "stdout": "", "stderr": "fd: readonly variable\n", "status": 1},
  {"source": "readonly fd=old;set -e;! {fd}<<< text; printf after", "stdout": "after", "stderr": "fd: readonly variable\n", "status": 0},
  {"source": "readonly fd=old;set -eE; trap 'printf ERR' ERR;! : {fd}<<< text; printf after", "stdout": "", "stderr": "fd: readonly variable\n", "status": 1},
  {"source": "readonly fd=old;set -eE; trap 'printf ERR' ERR;! {fd}<<< text; printf after", "stdout": "after", "stderr": "fd: readonly variable\n", "status": 0},
  {"source": "readonly -a arr;declare -n ref='arr[-1]'; ! : {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr;declare -n ref='arr[-1]';set -e; ! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr;declare -n ref='arr[-1]'; ! : {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr;declare -n ref='arr[-1]';set -e; ! : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr;declare -n ref='arr[-1]'; ! : {arr[-2]}<<< text; printf after", "stdout": "after", "stderr": "arr[-2]: bad array subscript\narr[-2]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr;declare -n ref='arr[-1]';set -e; ! : {arr[-2]}<<< text; printf after", "stdout": "", "stderr": "arr[-2]: bad array subscript\n", "status": 1},
  {"source": "readonly -a arr=();declare -n ref='arr[-1]'; ! : {ref}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=();declare -n ref='arr[-1]';set -e; ! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "readonly -a arr=();declare -n ref='arr[-1]'; ! : {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=();declare -n ref='arr[-1]';set -e; ! : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "readonly -a arr=();declare -n ref='arr[-1]'; ! : {arr[-2]}<<< text; printf after", "stdout": "after", "stderr": "arr[-2]: bad array subscript\narr[-2]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=();declare -n ref='arr[-1]';set -e; ! : {arr[-2]}<<< text; printf after", "stdout": "", "stderr": "arr[-2]: bad array subscript\n", "status": 1},
  {"source": "readonly arr=old;declare -n ref='arr[-1]'; ! : {ref}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly arr=old;declare -n ref='arr[-1]';set -e; ! : {ref}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly arr=old;declare -n ref='arr[-1]'; ! : {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly arr=old;declare -n ref='arr[-1]';set -e; ! : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly arr=old;declare -n ref='arr[-1]'; ! : {arr[-2]}<<< text; printf after", "stdout": "after", "stderr": "arr[-2]: bad array subscript\narr[-2]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly arr=old;declare -n ref='arr[-1]';set -e; ! : {arr[-2]}<<< text; printf after", "stdout": "", "stderr": "arr[-2]: bad array subscript\n", "status": 1},
  {"source": "declare arr;declare -n ref='arr[-1]'; : {arr[-1]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"10\")\n", "stderr": "", "status": 0},
  {"source": "declare arr;declare -n ref='arr[-1]'; : {ref}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"10\")\n", "stderr": "", "status": 0},
  {"source": "arr=old;declare -n ref='arr[-1]'; : {arr[-1]}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"10\")\n", "stderr": "", "status": 0},
  {"source": "arr=old;declare -n ref='arr[-1]'; : {ref}<<< text; declare -p arr", "stdout": "declare -a arr=([0]=\"10\")\n", "stderr": "", "status": 0},
  {"source": "declare -a arr;declare -n ref='arr[-1]'; : {arr[-1]}<<< text; declare -p arr", "stdout": "declare -a arr\n", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": "declare -a arr;declare -n ref='arr[-1]'; : {ref}<<< text; declare -p arr", "stdout": "declare -a arr\n", "stderr": "arr[-1]: bad array subscript\nref: cannot assign fd to variable\n", "status": 0},
  {"source": "declare -a arr=();declare -n ref='arr[-1]'; : {arr[-1]}<<< text; declare -p arr", "stdout": "declare -a arr=()\n", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": "declare -a arr=();declare -n ref='arr[-1]'; : {ref}<<< text; declare -p arr", "stdout": "declare -a arr=()\n", "stderr": "arr[-1]: bad array subscript\nref: cannot assign fd to variable\n", "status": 0},

];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`readonly descriptor failure ${index}, restore=${restore}`, async () => {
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
