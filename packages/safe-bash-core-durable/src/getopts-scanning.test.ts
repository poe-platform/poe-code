import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
{"source": "set -- -abc; getopts abc o; declare OPTIND; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; export OPTIND; getopts abc o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; export -n OPTIND; getopts abc o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; declare -p OPTIND; getopts abc o; echo \"$o:$OPTIND\"", "output": "declare -i OPTIND=\"1\"\nb:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; f(){ local OPTIND=1; getopts abc o \"$@\"; local OPTIND; getopts abc o \"$@\"; echo \"$o:$OPTIND\"; }; f \"$@\"; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\nb:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; declare -g OPTIND=1; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; declare -g OPTIND; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; declare -g OPTIND=(1 2); getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; declare -gx OPTIND; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "getopts --help 1>&-", "output": "", "status": 2, "error": false},
{"source": "set -- -abc; getopts abc o; OPTIND=2 getopts; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": true},
{"source": "set -- -abc; getopts abc o; OPTIND=2 command; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; OPTIND=2 builtin; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc; getopts abc o; OPTIND=2 command -z; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": true},
{"source": "f(){ local OPTIND=1; declare -g OPTIND=2+3; }; f; echo \"$OPTIND\"", "output": "5\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; f(){ local OPTIND=1; declare -g OPTIND=2; }; f; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": false},
{"source": "OPTIND=(1 2); set -- -abc; getopts abc o; unset \"OPTIND[1]\"; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "OPTIND=(1 2); set -- -abc; getopts abc o; unset \"OPTIND[@]\"; getopts abc o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; OPTIND[1]=2; getopts abcde o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; OPTIND[0]=2; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:2\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; unset \"OPTIND[1]\"; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": true},
{"source": "set -- -abc -de; getopts abcde o; read \"OPTIND[0]\" <<< 1; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; read \"OPTIND[1]\" <<< 2; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; read -a OPTIND <<< \"1 2\"; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; mapfile -t OPTIND <<< 1; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; declare OPTIND[1]=2; getopts abcde o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; export OPTIND=2; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:2\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; for OPTIND in 2; do :; done; getopts abcde o; echo \"$o:$OPTIND\"", "output": "b:2\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; for OPTIND in 1; do :; done; getopts abcde o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; OPTIND=(1 2); getopts abcde o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; OPTIND+=(2); getopts abcde o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "set -- -abc -de; getopts abcde o; unset \"OPTIND[0]\"; getopts abcde o; echo \"$o:$OPTIND\"", "output": "a:1\n", "status": 0, "error": false},
{"source": "getopts a o -a; declare -p OPTARG", "output": "declare -- OPTARG\n", "status": 0, "error": false},
{"source": "export OPTARG=old; getopts a o -a; declare -p OPTARG", "output": "declare -x OPTARG\n", "status": 0, "error": false},
{"source": "f(){ local OPTARG=old; getopts a o -a; declare -p OPTARG; }; f", "output": "declare -- OPTARG\n", "status": 0, "error": false},
{"source": "f(){ local OPTARG=old; getopts a o -z; declare -p OPTARG; }; f", "output": "declare -- OPTARG\n", "status": 0, "error": true},
{"source": "f(){ local OPTARG=old; getopts a o; declare -p OPTARG; }; f", "output": "declare -- OPTARG\n", "status": 0, "error": false},
{"source": "OPTARG=outer; f(){ getopts a o; echo \"${OPTARG-unset}\"; }; OPTARG=temp f; echo \"$OPTARG\"", "output": "outer\nouter\n", "status": 0, "error": false},
{"source": "OPTARG=outer; f(){ getopts a o -a; echo \"${OPTARG-unset}\"; }; OPTARG=temp f; echo \"$OPTARG\"", "output": "unset\nouter\n", "status": 0, "error": false},
  { source: 'a=7; getopts a OPTIND -a; echo "$OPTIND"', output: '7\n', status: 0, error: false },
  { source: 'x=0; OPTIND="x++ + 1"; echo "$OPTIND:$x"', output: '1:1\n', status: 0, error: false },
  {
    "source": "OPTIND=2+3; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "x=4; OPTIND=x; echo \"$OPTIND\"",
    "output": "4\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTIND=0x10; echo \"$OPTIND\"",
    "output": "16\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTIND=08; echo wrong",
    "output": "",
    "status": 1,
    "error": true
  },
  {
    "source": "OPTIND=2foo; echo wrong",
    "output": "",
    "status": 1,
    "error": true
  },
  {
    "source": "set -u; OPTIND=missing; echo wrong",
    "output": "",
    "status": 127,
    "error": true
  },
  {
    "source": "unset OPTIND; OPTIND=2+3; echo \"$OPTIND\"",
    "output": "2+3\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTIND=2; OPTIND+=3; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "export OPTIND=2+3; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "declare OPTIND=2+3; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "read OPTIND <<< \"2+3\"; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "read \"OPTIND[0]\" <<< \"2+3\"; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "read -a OPTIND <<< \"2+3 4+5\"; echo \"${OPTIND[@]}\"",
    "output": "5 9\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTIND[0]=2+3; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTIND=(2+3 4+5); echo \"${OPTIND[@]}\"",
    "output": "5 9\n",
    "status": 0,
    "error": false
  },
  {
    "source": "for OPTIND in 2+3 4+5; do echo \"$OPTIND\"; done",
    "output": "5\n9\n",
    "status": 0,
    "error": false
  },
  {
    "source": "mapfile -t OPTIND <<< \"2+3\"; echo \"$OPTIND\"",
    "output": "5\n",
    "status": 0,
    "error": false
  },
  {
    "source": "f(){ local OPTIND=2+3; echo \"$OPTIND\"; }; f; echo \"$OPTIND\"",
    "output": "2+3\n1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "f(){ local OPTIND; OPTIND=2+3; echo \"$OPTIND\"; }; f; echo \"$OPTIND\"",
    "output": "2+3\n1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; getopts abc o; f(){ local OPTIND; getopts abc o \"$@\"; echo \"$o:$OPTIND\"; }; f \"$@\"; getopts abc o; echo \"$o:$OPTIND\"",
    "output": "a:1\nb:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTARG=old; getopts a o -a; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:a:unset:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTARG=(old keep); getopts a o -a; declare -p OPTARG",
    "output": "declare -a OPTARG=([0]= [1]=\"keep\")\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTARG=(old keep); getopts a o -z; declare -p OPTARG",
    "output": "",
    "status": 1,
    "error": true
  },
  {
    "source": "OPTARG=(old keep); getopts a o; declare -p OPTARG",
    "output": "",
    "status": 1,
    "error": true
  },
  {
    "source": "OPTARG=(old keep); getopts a: o -a value; declare -p OPTARG",
    "output": "declare -a OPTARG=([0]=\"value\" [1]=\"keep\")\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts a: OPTARG -z; echo \"$?:${OPTARG-unset}:$OPTIND\"",
    "output": "0:unset:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "getopts :a: OPTARG -z; echo \"$?:${OPTARG-unset}:$OPTIND\"",
    "output": "0:z:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts a: OPTARG -a; echo \"$?:${OPTARG-unset}:$OPTIND\"",
    "output": "0:unset:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "getopts :a: OPTARG -a; echo \"$?:${OPTARG-unset}:$OPTIND\"",
    "output": "0:a:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts a: \"bad-name\" -avalue; echo \"$?:${OPTARG-unset}:$OPTIND\"",
    "output": "1:value:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "OPTIND=1; getopts ab \"bad-name\" -ab; getopts ab o -ab; echo \"$?:$o:$OPTIND\"",
    "output": "0:b:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "getopts - o -a; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "getopts '' o -a; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "getopts -- -a o -a; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:a:unset:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -dvalue; while getopts abcd: o; do echo \"$o:${OPTARG-unset}:$OPTIND\"; done; echo \"$?:$o:$OPTIND\"",
    "output": "a:unset:1\nb:unset:1\nc:unset:2\nd:value:3\n0:?:3\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -az -b; while getopts :ab: o; do echo \"$o:${OPTARG-unset}:$OPTIND\"; done",
    "output": "a:unset:1\n?:z:2\n::b:3\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -- -a; getopts a o; echo \"$?:$o:$OPTIND\"; getopts a o; echo \"$?:$o:$OPTIND\"",
    "output": "1:?:2\n0:a:3\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- plain -a; getopts a o; echo \"$?:$o:$OPTIND\"; getopts a o; echo \"$?:$o:$OPTIND\"",
    "output": "1:?:1\n1:?:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- - -a; getopts a o; echo \"$?:$o:$OPTIND\"",
    "output": "1:?:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts a: o -a --; echo \"$?:$o:$OPTARG:$OPTIND\"",
    "output": "0:a:--:3\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -ab; getopts ab o; (getopts ab o; echo \"$o:$OPTIND\"); getopts ab o; echo \"$o:$OPTIND\"",
    "output": "b:2\nb:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -ab; getopts ab o; result=$(getopts ab o; echo \"$o:$OPTIND\"); echo \"$result\"; getopts ab o; echo \"$o:$OPTIND\"",
    "output": "b:2\nb:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTERR=\"0\"; getopts a o -z; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTERR=\"1\"; getopts a o -z; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "OPTERR=\"abc\"; getopts a o -z; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTERR=\"\"; getopts a o -z; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "OPTERR=\"01\"; getopts a o -z; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": true
  },
  {
    "source": "OPTERR=\"1junk\"; getopts a o -z; echo \"$?:$o:${OPTARG-unset}:$OPTIND\"",
    "output": "0:?:unset:2\n",
    "status": 0,
    "error": true
  }
];
for (const entry of cases) test('getopts retains scan and variable state across every event: ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(),
    { name: 'echo', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(' ') + '\n')); return { exitCode: 0 }; } },
    { name: 'true', execute: () => ({ exitCode: 0 }) },
  ]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 900 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    assert.equal(execution.result.stderr.length > 0, entry.error, new TextDecoder().decode(execution.result.stderr));
  } finally { await fs.destroy(); }
});
