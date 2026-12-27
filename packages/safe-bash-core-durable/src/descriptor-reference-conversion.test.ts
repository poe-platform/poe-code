import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -a root=([0]=\"10\")\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[-1]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -a root=([0]=\"10\")\ndeclare -n fd=\"root[-1]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[-2]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -- root\ndeclare -n fd=\"root[-2]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[@]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -- root\ndeclare -n fd=\"root[@]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[$(declare -p root >&2; printf 0)]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -a root=([0]=\"10\")\ndeclare -n fd=\"root[\\$(declare -p root >&2; printf 0)]\"\n",
    "stderr": "warning: root: removing nameref attribute\ndeclare -- root\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[1/0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "",
    "stderr": "warning: root: removing nameref attribute\n1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "arr=(old); declare -rn root=arr; declare -n fd='root[0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -r root\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -rn root=arr; declare -n fd='root[-1]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -r root\ndeclare -n fd=\"root[-1]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -rn root=arr; declare -n fd='root[-2]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -r root\ndeclare -n fd=\"root[-2]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -rn root=arr; declare -n fd='root[@]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -r root\ndeclare -n fd=\"root[@]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -rn root=arr; declare -n fd='root[$(declare -p root >&2; printf 0)]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -r root\ndeclare -n fd=\"root[\\$(declare -p root >&2; printf 0)]\"\n",
    "stderr": "warning: root: removing nameref attribute\ndeclare -r root\nroot: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -rn root=arr; declare -n fd='root[1/0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "",
    "stderr": "warning: root: removing nameref attribute\n1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "arr=(old); declare -xn root=arr; declare -n fd='root[0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -ax root=([0]=\"10\")\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -xn root=arr; declare -n fd='root[-1]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -ax root=([0]=\"10\")\ndeclare -n fd=\"root[-1]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -xn root=arr; declare -n fd='root[-2]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -x root\ndeclare -n fd=\"root[-2]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -xn root=arr; declare -n fd='root[@]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -x root\ndeclare -n fd=\"root[@]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -xn root=arr; declare -n fd='root[$(declare -p root >&2; printf 0)]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -ax root=([0]=\"10\")\ndeclare -n fd=\"root[\\$(declare -p root >&2; printf 0)]\"\n",
    "stderr": "warning: root: removing nameref attribute\ndeclare -x root\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -xn root=arr; declare -n fd='root[1/0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "",
    "stderr": "warning: root: removing nameref attribute\n1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "arr=(old); declare -tn root=arr; declare -n fd='root[0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -at root=([0]=\"10\")\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -tn root=arr; declare -n fd='root[-1]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -at root=([0]=\"10\")\ndeclare -n fd=\"root[-1]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -tn root=arr; declare -n fd='root[-2]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -t root\ndeclare -n fd=\"root[-2]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -tn root=arr; declare -n fd='root[@]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -t root\ndeclare -n fd=\"root[@]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -tn root=arr; declare -n fd='root[$(declare -p root >&2; printf 0)]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -at root=([0]=\"10\")\ndeclare -n fd=\"root[\\$(declare -p root >&2; printf 0)]\"\n",
    "stderr": "warning: root: removing nameref attribute\ndeclare -t root\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -tn root=arr; declare -n fd='root[1/0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "",
    "stderr": "warning: root: removing nameref attribute\n1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "arr=(old); declare -n root; declare -n fd='root[0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -a root=([0]=\"10\")\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root; declare -n fd='root[-1]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -a root=([0]=\"10\")\ndeclare -n fd=\"root[-1]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root; declare -n fd='root[-2]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -- root\ndeclare -n fd=\"root[-2]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root; declare -n fd='root[@]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -- root\ndeclare -n fd=\"root[@]\"\n",
    "stderr": "warning: root: removing nameref attribute\nroot[@]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root; declare -n fd='root[$(declare -p root >&2; printf 0)]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -a root=([0]=\"10\")\ndeclare -n fd=\"root[\\$(declare -p root >&2; printf 0)]\"\n",
    "stderr": "warning: root: removing nameref attribute\ndeclare -- root\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root; declare -n fd='root[1/0]'; : {fd}<<< text; declare -p arr root fd",
    "stdout": "",
    "stderr": "warning: root: removing nameref attribute\n1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "arr=(10); declare -n root=arr; declare -n fd='root[0]'; : {fd}>&-; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"10\")\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[0]'; : {fd}<<< text; read -u \"${root[0]}\" line; : {fd}>&-; printf '%s' \"$line\"; declare -p root",
    "stdout": "textdeclare -a root=([0]=\"10\")\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[0]'; {fd}<<< text; declare -p arr root fd",
    "stdout": "declare -a arr=([0]=\"old\")\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -rn root=arr; declare -n fd='root[0]'; set -e; ! : {fd}<<< text; printf after",
    "stdout": "",
    "stderr": "warning: root: removing nameref attribute\nroot: readonly variable\n",
    "status": 1
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[-2]'; set -e; ! : {fd}<<< text; printf after",
    "stdout": "",
    "stderr": "warning: root: removing nameref attribute\nroot[-2]: bad array subscript\n",
    "status": 1
  },
  {
    "source": "arr=(old); f(){ local -n root=arr; local -n fd='root[0]'; : {fd}<<< text; declare -p root fd; }; f; declare -p arr",
    "stdout": "declare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\ndeclare -a arr=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[0]'; (: {fd}<<< text; declare -p root fd); declare -p arr root fd",
    "stdout": "declare -a root=([0]=\"10\")\ndeclare -n fd=\"root[0]\"\ndeclare -a arr=([0]=\"old\")\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n fd='root[0]'; f(){ local -n alias=fd; : {alias}<<< text; declare -p root fd alias; }; f; declare -p arr",
    "stdout": "declare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\ndeclare -n alias=\"fd\"\ndeclare -a arr=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; declare -n alias=fd; f(){ local -n fd='root[0]'; : {alias}<<< text; declare -p root fd alias; }; f; declare -p arr",
    "stdout": "declare -a root=([0]=\"10\")\ndeclare -n fd=\"root[0]\"\ndeclare -n alias=\"fd\"\ndeclare -a arr=([0]=\"old\")\n",
    "stderr": "warning: root: removing nameref attribute\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; f(){ local -n fd='root[-2]'; : {fd}<<< text; declare -p root fd; }; f; declare -p arr",
    "stdout": "declare -n root=\"arr\"\ndeclare -n fd=\"root[-2]\"\ndeclare -a arr=([0]=\"old\")\n",
    "stderr": "root[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); readonly arr; declare -n root=arr; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p root fd; }; f; declare -p arr",
    "stdout": "declare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\ndeclare -ar arr=([0]=\"old\")\n",
    "stderr": "root: readonly variable\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root='arr[1]'; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p root fd; }; f; declare -p arr",
    "stdout": "declare -n root=\"arr[1]\"\ndeclare -n fd=\"root[0]\"\ndeclare -a arr=([0]=\"old\")\n",
    "stderr": ":: `arr[1]': not a valid identifier\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p root fd; }; f; declare -p arr",
    "stdout": "declare -n root\ndeclare -n fd=\"root[0]\"\ndeclare -a arr=([0]=\"old\")\n",
    "stderr": ":: `': not a valid identifier\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p root other fd; }; f",
    "stdout": "declare -a root=([0]=\"10\")\ndeclare -n other=\"root\"\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); f(){ local -n fd='arr[$(declare -p arr >&2; printf 0)]'; : {fd}<<< t; declare -p arr fd; }; f",
    "stdout": "declare -ai arr=([0]=\"10\")\ndeclare -n fd=\"arr[\\$(declare -p arr >&2; printf 0)]\"\n",
    "stderr": "declare -ai arr=([0]=\"5\")\n",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); declare -n root=arr; f(){ local -n fd='root[$(declare -p arr >&2; printf 0)]'; : {fd}<<< t; declare -p arr root fd; }; f",
    "stdout": "declare -ai arr=([0]=\"10\")\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[\\$(declare -p arr >&2; printf 0)]\"\n",
    "stderr": "declare -ai arr=([0]=\"5\")\n",
    "status": 0
  },
  {
    "source": "declare -A arr=([slot]=old); declare -n root=arr; f(){ local -n fd='root[slot]'; : {fd}<<< t; declare -p arr root fd; }; f",
    "stdout": "declare -A arr=([slot]=\"10\" )\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[slot]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; f(){ local -n fd='root[0]'; g; }; g(){ : {fd}<<< t; declare -p arr root fd; }; f",
    "stdout": "declare -a arr=([0]=\"10\")\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; f(){ local -n fd='root[0]'; (: {fd}<<< t; declare -p arr root fd); declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"10\")\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\ndeclare -a arr=([0]=\"old\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; f(){ local -n fd='root[0]'; : {fd}<<< t | :; declare -p arr; }; f",
    "stdout": "declare -a arr=([0]=\"old\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); declare -n root=arr; f(){ local -n fd='root[0]'; : {fd}<<< text; read -u \"${arr[0]}\" line; : {fd}>&-; printf '%s' \"$line\"; declare -p arr root fd; }; f",
    "stdout": "textdeclare -a arr=([0]=\"10\")\ndeclare -n root=\"arr\"\ndeclare -n fd=\"root[0]\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=(old); readonly arr; declare -n root=arr; f(){ local -n fd='root[0]'; set -e; ! : {fd}<<< t; printf after; }; f",
    "stdout": "",
    "stderr": "root: readonly variable\n",
    "status": 1
  },
  {
    "source": "arr=(old); declare -n root=arr; f(){ local -n fd='root[-2]'; set -e; ! : {fd}<<< t; printf after; }; f",
    "stdout": "",
    "stderr": "root[-2]: bad array subscript\n",
    "status": 1
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`descriptor reference conversion ${index}, restore=${restore}`, async () => {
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
