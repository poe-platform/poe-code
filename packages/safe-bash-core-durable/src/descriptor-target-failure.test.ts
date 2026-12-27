import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {"source": " : {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": " ! : {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": " if : {arr[-1]}<<< text; then printf wrong; fi; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": " {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": " ! {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": "set -e; : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; ! : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; if : {arr[-1]}<<< text; then printf wrong; fi; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -e; ! {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "set -eE; trap 'printf ERR' ERR; : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; ! : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; if : {arr[-1]}<<< text; then printf wrong; fi; printf after", "stdout": "", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; {arr[-1]}<<< text; printf after", "stdout": "ERR", "stderr": "arr[-1]: bad array subscript\n", "status": 1},
  {"source": "set -eE; trap 'printf ERR' ERR; ! {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr[-1]: bad array subscript\n", "status": 0},
  {"source": "  ! : {arr[@]}<<< text; printf after", "stdout": "after", "stderr": "arr[@]: bad array subscript\narr[@]: cannot assign fd to variable\n", "status": 0},
  {"source": " set -e; ! : {arr[@]}<<< text; printf after", "stdout": "", "stderr": "arr[@]: bad array subscript\n", "status": 1},
  {"source": " set -eE; trap 'printf ERR' ERR; ! : {arr[@]}<<< text; printf after", "stdout": "", "stderr": "arr[@]: bad array subscript\n", "status": 1},
  {"source": "  ! : {arr[*]}<<< text; printf after", "stdout": "after", "stderr": "arr[*]: bad array subscript\narr[*]: cannot assign fd to variable\n", "status": 0},
  {"source": " set -e; ! : {arr[*]}<<< text; printf after", "stdout": "", "stderr": "arr[*]: bad array subscript\n", "status": 1},
  {"source": " set -eE; trap 'printf ERR' ERR; ! : {arr[*]}<<< text; printf after", "stdout": "", "stderr": "arr[*]: bad array subscript\n", "status": 1},
  {"source": "arr=(one);  ! : {arr[-3]}<<< text; printf after", "stdout": "after", "stderr": "arr[-3]: bad array subscript\narr[-3]: cannot assign fd to variable\n", "status": 0},
  {"source": "arr=(one); set -e; ! : {arr[-3]}<<< text; printf after", "stdout": "", "stderr": "arr[-3]: bad array subscript\n", "status": 1},
  {"source": "arr=(one); set -eE; trap 'printf ERR' ERR; ! : {arr[-3]}<<< text; printf after", "stdout": "", "stderr": "arr[-3]: bad array subscript\n", "status": 1},
  {"source": "declare -A arr;  ! : {arr[\"\"]}<<< text; printf after", "stdout": "after", "stderr": "arr[\"\"]: bad array subscript\narr[\"\"]: cannot assign fd to variable\n", "status": 0},
  {"source": "declare -A arr; set -e; ! : {arr[\"\"]}<<< text; printf after", "stdout": "", "stderr": "arr[\"\"]: bad array subscript\n", "status": 1},
  {"source": "declare -A arr; set -eE; trap 'printf ERR' ERR; ! : {arr[\"\"]}<<< text; printf after", "stdout": "", "stderr": "arr[\"\"]: bad array subscript\n", "status": 1},
  {"source": "readonly -a arr=(one);  ! : {arr[1]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\narr[1]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=(one); set -e; ! : {arr[1]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "readonly -a arr=(one); set -eE; trap 'printf ERR' ERR; ! : {arr[1]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "declare -Ar arr=([key]=one);  ! : {arr[key]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\narr[key]: cannot assign fd to variable\n", "status": 0},
  {"source": "declare -Ar arr=([key]=one); set -e; ! : {arr[key]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "declare -Ar arr=([key]=one); set -eE; trap 'printf ERR' ERR; ! : {arr[key]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": " ! : {arr[-1]}>&-; printf after", "stdout": "after", "stderr": "arr[-1]: ambiguous redirect\n", "status": 0},
  {"source": "set -e; ! : {arr[-1]}>&-; printf after", "stdout": "after", "stderr": "arr[-1]: ambiguous redirect\n", "status": 0},
  {"source": " ! : {arr[@]}>&-; printf after", "stdout": "after", "stderr": "arr[@]: ambiguous redirect\n", "status": 0},
  {"source": "set -e; ! : {arr[@]}>&-; printf after", "stdout": "after", "stderr": "arr[@]: ambiguous redirect\n", "status": 0},
  {"source": " ! : {arr[\"\"]}>&-; printf after", "stdout": "after", "stderr": "arr[\"\"]: ambiguous redirect\n", "status": 0},
  {"source": "set -e; ! : {arr[\"\"]}>&-; printf after", "stdout": "after", "stderr": "arr[\"\"]: ambiguous redirect\n", "status": 0},
  {"source": "i=0; readonly -a arr=(one); : {arr[i++]}<<< text; declare -p i arr", "stdout": "declare -- i=\"1\"\ndeclare -ar arr=([0]=\"one\")\n", "stderr": "arr: readonly variable\narr[i++]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=(one); : {arr[$(printf side >&2; printf 1)]}<<< text; printf after", "stdout": "after", "stderr": "sidearr: readonly variable\narr[$(printf side 1>&2; printf 1)]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr; : {arr[-1]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\narr[-1]: cannot assign fd to variable\n", "status": 0},
  {"source": "set -e; readonly -a arr; ! : {arr[-1]}<<< text; printf after", "stdout": "", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "declare -Ar arr=([x]=one); : {arr[$(printf side >&2; printf x)]}<<< text; printf after", "stdout": "after", "stderr": "sidearr: readonly variable\narr[$(printf side 1>&2; printf x)]: cannot assign fd to variable\n", "status": 0},
  {"source": "readonly -a arr=(one); {arr[1]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\narr[1]: cannot assign fd to variable\n", "status": 0},
  {"source": "set -e; readonly -a arr=(one); ! {arr[1]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\n", "status": 0},
  {"source": "set -eE; trap 'printf ERR' ERR; readonly -a arr=(one); ! {arr[1]}<<< text; printf after", "stdout": "after", "stderr": "arr: readonly variable\n", "status": 0},
  {"source": "set -eE; trap 'printf ERR' ERR; readonly -a arr=(one); {arr[1]}<<< text; printf after", "stdout": "ERR", "stderr": "arr: readonly variable\n", "status": 1},
  {"source": "set -e; : {arr[1/0]}<<< text; printf after", "stdout": "", "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "! : {arr[1/0]}<<< text; printf after", "stdout": "", "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "set -e; : {arr[1/0]}>&-; printf after", "stdout": "", "stderr": "arr[1/0]: ambiguous redirect\n", "status": 1},
  {"source": " ! : {arr[1/0]}>&-; printf after", "stdout": "after", "stderr": "arr[1/0]: ambiguous redirect\n", "status": 0},
  {"source": " ! : {arr[$(printf effect >&2; printf 0)]}>&-; printf after", "stdout": "after", "stderr": "arr[$(printf effect 1>&2; printf 0)]: ambiguous redirect\n", "status": 0},
  {"source": "declare -a arr; ! : {arr[1/0]}>&-; printf after", "stdout": "after", "stderr": "arr[1/0]: ambiguous redirect\n", "status": 0},
  {"source": "declare -a arr; ! : {arr[$(printf effect >&2; printf 0)]}>&-; printf after", "stdout": "after", "stderr": "arr[$(printf effect 1>&2; printf 0)]: ambiguous redirect\n", "status": 0},
  {"source": "arr=(one); ! : {arr[1/0]}>&-; printf after", "stdout": "", "stderr": "1/0: division by 0 (error token is \"0\")\n", "status": 1},
  {"source": "arr=(one); ! : {arr[$(printf effect >&2; printf 0)]}>&-; printf after", "stdout": "after", "stderr": "effect", "status": 0},
  {"source": "arr=one; ! : {arr[1/0]}>&-; printf after", "stdout": "after", "stderr": "", "status": 0},
  {"source": "arr=one; ! : {arr[$(printf effect >&2; printf 0)]}>&-; printf after", "stdout": "after", "stderr": "", "status": 0},

];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`direct descriptor failure ${index}, restore=${restore}`, async () => {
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
