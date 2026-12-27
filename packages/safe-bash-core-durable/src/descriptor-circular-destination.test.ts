import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "declare -n root=other other=root; : {root[0]}<<< text; declare -p root",
    "stdout": "declare -a root=([0]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; : {root[2]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; : {root[-1]}<<< text; declare -p root",
    "stdout": "declare -n root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nroot[-1]: bad array subscript\nroot[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; : {root[-2]}<<< text; declare -p root",
    "stdout": "declare -n root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nroot[-2]: bad array subscript\nroot[-2]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; : {root[$(declare -p root >&2; printf 2)]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\ndeclare -n root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([0]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; f(){ local -n fd='root[2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; f(){ local -n fd='root[-1]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -n root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nroot[-1]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; f(){ local -n fd='root[-2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -n root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nroot[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=other other=root; f(){ local -n fd='root[$(declare -p root >&2; printf 2)]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\ndeclare -n root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; : {root[0]}<<< text; declare -p root",
    "stdout": "declare -a root=([0]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; : {root[2]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; : {root[-1]}<<< text; declare -p root",
    "stdout": "declare -nr root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nroot[-1]: bad array subscript\nroot[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; : {root[-2]}<<< text; declare -p root",
    "stdout": "declare -nr root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nroot[-2]: bad array subscript\nroot[-2]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; : {root[$(declare -p root >&2; printf 2)]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\ndeclare -nr root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([0]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; f(){ local -n fd='root[2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; f(){ local -n fd='root[-1]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -nr root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nroot[-1]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; f(){ local -n fd='root[-2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -nr root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nroot[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -rn root=other; declare -n other=root; f(){ local -n fd='root[$(declare -p root >&2; printf 2)]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\ndeclare -nr root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; : {root[0]}<<< text; declare -p root",
    "stdout": "declare -a root=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; : {root[2]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; : {root[-1]}<<< text; declare -p root",
    "stdout": "declare -n root=\"one\"\n",
    "stderr": "root[-1]: bad array subscript\nroot[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; : {root[-2]}<<< text; declare -p root",
    "stdout": "declare -n root=\"one\"\n",
    "stderr": "root[-2]: bad array subscript\nroot[-2]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; : {root[$(declare -p root >&2; printf 2)]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "declare -n root=\"one\"\n",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; f(){ local -n fd='root[2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; f(){ local -n fd='root[-1]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -n root=\"one\"\n",
    "stderr": "root[-1]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; f(){ local -n fd='root[-2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -n root=\"one\"\n",
    "stderr": "root[-2]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n root=one one=two two=one; f(){ local -n fd='root[$(declare -p root >&2; printf 2)]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "declare -n root=\"one\"\n",
    "status": 0
  },
  {
    "source": "declare -xn root=other; declare -n other=root; : {root[2]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -xn root=other; declare -n other=root; : {root[-1]}<<< text; declare -p root",
    "stdout": "declare -nx root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nroot[-1]: bad array subscript\nroot[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -xn root=other; declare -n other=root; : {root[$(declare -p root >&2; printf 2)]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\ndeclare -nx root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -xn root=other; declare -n other=root; f(){ local -n fd='root[2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -xn root=other; declare -n other=root; f(){ local -n fd='root[-1]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -nx root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nroot[-1]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -xn root=other; declare -n other=root; f(){ local -n fd='root[$(declare -p root >&2; printf 2)]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\ndeclare -nx root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -tn root=other; declare -n other=root; : {root[2]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -tn root=other; declare -n other=root; : {root[-1]}<<< text; declare -p root",
    "stdout": "declare -nt root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\nroot[-1]: bad array subscript\nroot[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -tn root=other; declare -n other=root; : {root[$(declare -p root >&2; printf 2)]}<<< text; declare -p root",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\ndeclare -nt root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -tn root=other; declare -n other=root; f(){ local -n fd='root[2]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -tn root=other; declare -n other=root; f(){ local -n fd='root[-1]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -nt root=\"other\"\n",
    "stderr": "warning: root: circular name reference\nroot[-1]: bad array subscript\nfd: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -tn root=other; declare -n other=root; f(){ local -n fd='root[$(declare -p root >&2; printf 2)]'; : {fd}<<< text; declare -p root; }; f",
    "stdout": "declare -a root=([2]=\"10\")\n",
    "stderr": "warning: root: circular name reference\ndeclare -nt root=\"other\"\nwarning: root: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n x=y y=x; arr=(old); : {arr[x=2]}<<< text; declare -p arr x y",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\ndeclare -n x=\"y\"\ndeclare -n y=\"x\"\n",
    "stderr": "warning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n x=y y=x; arr=(old); : {arr[x=2+0]}<<< text; declare -p arr x y",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\ndeclare -n x=\"y\"\ndeclare -n y=\"x\"\n",
    "stderr": "warning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n x=y y=x; arr=(old); f(){ local -n fd='arr[x=2]'; : {fd}<<< text; declare -p arr x y; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\ndeclare -n x=\"y\"\ndeclare -n y=\"x\"\n",
    "stderr": "warning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -n x=y y=x; arr=(old); f(){ local -n fd='arr[(x=2,2)]'; : {fd}<<< text; declare -p arr x y; }; f",
    "stdout": "declare -a arr=([0]=\"old\" [2]=\"10\")\ndeclare -n x=\"y\"\ndeclare -n y=\"x\"\n",
    "stderr": "warning: x: circular name reference\nwarning: x: circular name reference\n",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`circular descriptor destination ${index}, restore=${restore}`, async () => {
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
