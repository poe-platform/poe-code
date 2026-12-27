import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash results; reference commands are not run by the test suite.
const cases = [
  {
    "source": "arr=5; declare -n ref=arr; : {ref[0]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -a arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=5; declare -n ref=arr; : {ref[-1]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -a arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "arr=5; declare -n ref=arr; : {ref[$(declare -p arr ref >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -a arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "declare -- arr=\"5\"\ndeclare -n ref=\"arr\"\n",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); declare -n ref=arr; : {ref[0]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -ai arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); declare -n ref=arr; : {ref[-1]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -ai arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); declare -n ref=arr; : {ref[$(declare -p arr ref >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -ai arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "declare -a arr=([0]=\"5\")\ndeclare -n ref=\"arr\"\n",
    "status": 0
  },
  {
    "source": "declare -A arr=([slot]=5); declare -n ref=arr; : {ref[0]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -A arr=([slot]=\"5\" [0]=\"10\" )\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A arr=([slot]=5); declare -n ref=arr; : {ref[-1]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -A arr=([slot]=\"5\" [-1]=\"10\" )\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A arr=([slot]=5); declare -n ref=arr; : {ref[$(declare -p arr ref >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -A arr=([slot]=\"5\" [0]=\"10\" )\ndeclare -n ref=\"arr\"\n",
    "stderr": "declare -A arr=([slot]=\"5\" )\ndeclare -n ref=\"arr\"\n",
    "status": 0
  },
  {
    "source": "declare -n arr=target; target=5; declare -n ref=arr; : {ref[0]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -n arr=\"target\"\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n arr=target; target=5; declare -n ref=arr; : {ref[-1]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -n arr=\"target\"\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -n arr=target; target=5; declare -n ref=arr; : {ref[$(declare -p arr ref >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p arr ref",
    "stdout": "status:0|declare -n arr=\"target\"\ndeclare -n ref=\"arr\"\n",
    "stderr": "declare -n arr=\"target\"\ndeclare -n ref=\"arr\"\n",
    "status": 0
  },
  {
    "source": "declare -a arr=(a b c); declare -n ref=\"arr[1]\"; : {ref[$(printf side >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref=\"arr[1]\"\ndeclare -a arr=([0]=\"a\" [1]=\"b\" [2]=\"c\")\n",
    "stderr": "side:: `arr[1]': not a valid identifier\nref[$(printf side 1>&2; printf 0)]: cannot assign fd to variable\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -a arr=(a b c); declare -n ref=\"arr[1]\"; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref=\"arr[1]\"\ndeclare -a arr=([0]=\"a\" [1]=\"b\" [2]=\"c\")\n",
    "stderr": "ref[$(printf side 1>&2; printf 0)]: ambiguous redirect\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -A arr=([slot]=a); declare -n ref=\"arr[slot]\"; : {ref[$(printf side >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref=\"arr[slot]\"\ndeclare -A arr=([slot]=\"a\" )\n",
    "stderr": "side:: `arr[slot]': not a valid identifier\nref[$(printf side 1>&2; printf 0)]: cannot assign fd to variable\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -A arr=([slot]=a); declare -n ref=\"arr[slot]\"; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref=\"arr[slot]\"\ndeclare -A arr=([slot]=\"a\" )\n",
    "stderr": "ref[$(printf side 1>&2; printf 0)]: ambiguous redirect\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -n ref; : {ref[$(printf side >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref\n",
    "stderr": "side:: `': not a valid identifier\nref[$(printf side 1>&2; printf 0)]: cannot assign fd to variable\ndeclare: arr: not found\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -n ref; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref\n",
    "stderr": "ref[$(printf side 1>&2; printf 0)]: ambiguous redirect\ndeclare: arr: not found\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -n ref=absent; : {ref[$(printf side >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:0|declare -n ref=\"absent\"\ndeclare -a absent=([0]=\"10\")\n",
    "stderr": "sidedeclare: arr: not found\n",
    "status": 1
  },
  {
    "source": "declare -n ref=absent; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref=\"absent\"\n",
    "stderr": "ref[$(printf side 1>&2; printf 0)]: ambiguous redirect\ndeclare: arr: not found\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -n a=b; declare -n b=a; declare -n ref=a; : {ref[$(printf side >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:0|declare -a ref=([0]=\"10\")\n",
    "stderr": "sidedeclare: arr: not found\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -n a=b; declare -n b=a; declare -n ref=a; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref=\"a\"\n",
    "stderr": "ref[$(printf side 1>&2; printf 0)]: ambiguous redirect\ndeclare: arr: not found\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -ar arr=(a b); declare -n ref=arr; : {ref[$(printf side >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:1|declare -n ref=\"arr\"\ndeclare -ar arr=([0]=\"a\" [1]=\"b\")\n",
    "stderr": "sideref: readonly variable\nref[$(printf side 1>&2; printf 0)]: cannot assign fd to variable\ndeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -ar arr=(a b); declare -n ref=arr; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:0|declare -n ref=\"arr\"\ndeclare -ar arr=([0]=\"a\" [1]=\"b\")\n",
    "stderr": "sidedeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -rn ref=arr; arr=5; : {ref[$(printf side >&2; printf 0)]}<<< text; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:0|declare -nr ref=\"arr\"\ndeclare -a arr=([0]=\"10\")\n",
    "stderr": "sidedeclare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -rn ref=arr; arr=5; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s|' \"$?\"; declare -p ref arr absent",
    "stdout": "status:0|declare -nr ref=\"arr\"\ndeclare -- arr=\"5\"\n",
    "stderr": "declare: absent: not found\n",
    "status": 1
  },
  {
    "source": "declare -n ref='arr[1]'; set -e; ! : {ref[0]}<<< t; printf after",
    "stdout": "after",
    "stderr": ":: `arr[1]': not a valid identifier\nref[0]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -n ref; set -e; ! : {ref[0]}<<< t; printf after",
    "stdout": "after",
    "stderr": ":: `': not a valid identifier\nref[0]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "arr=5; declare -n ref=arr; : {ref[0]}<<< text; read -u \"${arr[0]}\" x; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s,x:%s' \"$?\" \"$x\"",
    "stdout": "status:0,x:text",
    "stderr": "side",
    "status": 0
  },
  {
    "source": "declare -a arr; declare -n ref=arr; : {ref[$(printf side >&2; printf 0)]}>&-; printf 'status:%s' \"$?\"",
    "stdout": "status:1",
    "stderr": "ref[$(printf side 1>&2; printf 0)]: ambiguous redirect\n",
    "status": 0
  },
  {
    "source": "declare -n a=b; declare -n b=a; declare -n ref=a; : {ref[$(declare -p ref >&2; printf 0)]}<<< t; declare -p ref",
    "stdout": "declare -a ref=([0]=\"10\")\n",
    "stderr": "declare -n ref=\"a\"\n",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); f(){ local -n ref=arr; : {ref[0]}<<< t; declare -p ref; }; f; declare -p arr",
    "stdout": "declare -n ref=\"arr\"\ndeclare -ai arr=([0]=\"10\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); f(){ local -n arr=arr; : {arr[$(declare -p arr >&2; printf 0)]}<<< t; declare -p arr; }; f; declare -p arr",
    "stdout": "declare -n arr=\"arr\"\ndeclare -ai arr=([0]=\"10\")\n",
    "stderr": "local: warning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\ndeclare -n arr=\"arr\"\nwarning: arr: circular name reference\n",
    "status": 0
  },
  {
    "source": "arr=(10); f(){ local -n arr=arr; : {arr[$(printf side >&2; printf 0)]}>&-; }; f",
    "stdout": "",
    "stderr": "local: warning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\nside",
    "status": 0
  },
  {
    "source": "arr=(5); f(){ local -n arr=arr; declare -n ref=arr; : {ref[$(printf side >&2; printf 0)]}<<< t; }; f; declare -p arr",
    "stdout": "declare -a arr=([0]=\"10\")\n",
    "stderr": "local: warning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: ref: circular name reference\nwarning: ref: circular name reference\nsidewarning: ref: circular name reference\n",
    "status": 0
  },
  {
    "source": "declare -a arr; f(){ local -n arr=arr; : {arr[-1]}<<< t; }; f",
    "stdout": "",
    "stderr": "local: warning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\narr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n",
    "status": 1
  },
  {
    "source": "declare -a arr; f(){ local -n arr=arr; : {arr[1/0]}<<< t; }; f",
    "stdout": "",
    "stderr": "local: warning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\nwarning: arr: circular name reference\n1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -n ref='arr[1]'; : {ref[1/0]}<<< text; printf after",
    "stdout": "",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 1
  },
  {
    "source": "declare -n arr=target; target=5; declare -n ref=arr; : {ref[0]}<<< t; declare -p target arr ref",
    "stdout": "declare -a target=([0]=\"10\")\ndeclare -n arr=\"target\"\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ar arr; declare -n ref=arr; : {ref[-1]}<<< t; declare -p arr ref",
    "stdout": "declare -ar arr\ndeclare -n ref=\"arr\"\n",
    "stderr": "ref[-1]: bad array subscript\nref[-1]: cannot assign fd to variable\n",
    "status": 0
  },
  {
    "source": "declare -ar arr; declare -n ref=arr; set -e; ! : {ref[-1]}<<< t; printf after",
    "stdout": "",
    "stderr": "ref[-1]: bad array subscript\n",
    "status": 1
  },
  {
    "source": "declare -A arr=([slot]=5); declare -n ref=arr; : {ref[\"$(printf slot)\"]}<<< t; declare -p arr ref",
    "stdout": "declare -A arr=([slot]=\"10\" )\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); declare -n ref=arr; (: {ref[0]}<<< t; declare -p arr ref); declare -p arr ref",
    "stdout": "declare -ai arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\ndeclare -ai arr=([0]=\"5\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); declare -n ref=arr; { : {ref[0]}<<< t; } | :; declare -p arr ref",
    "stdout": "declare -ai arr=([0]=\"5\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -ai arr=(5); declare -n ref=arr; shopt -s lastpipe; : | { : {ref[0]}<<< t; }; declare -p arr ref",
    "stdout": "declare -ai arr=([0]=\"10\")\ndeclare -n ref=\"arr\"\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`descriptor nameref root ${index}, restore=${restore}`, async () => {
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
