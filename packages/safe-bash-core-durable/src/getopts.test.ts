import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

const cases = [
  {
    "source": "set -- -ab; getopts ab o; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"; OPTIND=1; getopts ab o; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "a:1\na:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -ab; getopts ab o; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"; getopts ab o; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "a:1\nb:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; getopts abc o; f(){ local OPTIND=1; getopts abc o; printf \"local=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; f; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "local=?:1\nouter=b:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -ab; getopts ab o; read OPTIND <<< 1; getopts ab o; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -ab; getopts ab o; ((OPTIND=1)); getopts ab o; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -ab; getopts ab o; set -- -cd; getopts abcd o; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "d:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts abcd o -ab; getopts abcd o -cd; printf \"%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "d:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -ab; getopts ab o; OPTIND=1 getopts ab o; printf \"prefix=%s:%s\\n\" \"$o\" \"$OPTIND\"; getopts ab o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "prefix=a:1\nouter=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=1; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=2; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:b:2:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=0; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=-1; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=abc; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=999; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "1:?:3:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; unset OPTIND; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; declare OPTIND=1; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; export OPTIND=1; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; read OPTIND <<< 1; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; ((OPTIND=1)); getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; ((OPTIND[0]=1)); getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:b:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND[0]=1; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND+=0; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; ((OPTIND++)); getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:b:2:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; OPTIND=1 :; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:a:1:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; set -- -de; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:e:2:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc -de; getopts abcde o; shift; getopts abcde o; printf \"%s:%s:%s:%s\\n\" \"$?\" \"$o\" \"$OPTIND\" \"${OPTARG-unset}\"",
    "output": "0:e:2:unset\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; getopts abc o; f(){ local OPTIND=1; getopts abc o; printf \"local=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; f \"$@\"; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "local=a:1\nouter=b:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=1 :; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "outer=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=2 :; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "outer=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=2 true; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "outer=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=2 command :; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "outer=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=2 echo x; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "x\nouter=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=1 f; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "f=?:1\nouter=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=2 f; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "f=?:1\nouter=?:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; f; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "f=?:1\nouter=b:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=1 getopts abc o; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "outer=a:1\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; f(){ getopts abc o \"$@\"; printf \"f=%s:%s\\n\" \"$o\" \"$OPTIND\"; }; getopts abc o; OPTIND=2 getopts abc o; getopts abc o; printf \"outer=%s:%s\\n\" \"$o\" \"$OPTIND\"",
    "output": "outer=?:2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts",
    "output": "",
    "status": 2,
    "error": true
  },
  {
    "source": "getopts ab",
    "output": "",
    "status": 2,
    "error": true
  },
  {
    "source": "getopts -- ab o -a",
    "output": "",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts -a o -a",
    "output": "",
    "status": 2,
    "error": true
  },
  {
    "source": "getopts ab 'bad-name' -ab; echo status=$? ind=$OPTIND arg=${OPTARG-none}",
    "output": "status=1 ind=1 arg=none\n",
    "status": 0,
    "error": true
  },
  {
    "source": "getopts ab 'a[1]' -ab; declare -p a; echo ind=$OPTIND",
    "output": "ind=1\n",
    "status": 0,
    "error": true
  },
  {
    "source": "getopts ab OPTIND -ab; echo status=$? ind=$OPTIND; getopts ab o -ab; echo status=$? o=$o ind=$OPTIND",
    "output": "status=0 ind=0\nstatus=0 o=b ind=2\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts a: OPTARG -a value; echo o=$OPTARG ind=$OPTIND",
    "output": "o=a ind=3\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTIND=2 getopts abc o -abc; echo after=$OPTIND:$o; getopts abc o -abc; echo next=$OPTIND:$o",
    "output": "after=2:?\nnext=2:?\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; getopts abc o; OPTIND=2 getopts abc o; echo after=$OPTIND:$o; getopts abc o; echo next=$OPTIND:$o",
    "output": "after=2:?\nnext=2:?\n",
    "status": 0,
    "error": false
  },
  {
    "source": "set -- -abc; getopts abc o; OPTIND=2 :; echo after=$OPTIND:$o; getopts abc o; echo next=$OPTIND:$o",
    "output": "after=1:a\nnext=1:a\n",
    "status": 0,
    "error": false
  },
  {
    "source": "o=old; o=temp getopts ab o -a; echo after=$OPTIND:$o",
    "output": "after=2:a\n",
    "status": 0,
    "error": false
  },
  {
    "source": "OPTARG=old; OPTARG=temp getopts a: o -a val; echo after=$OPTIND:$o:$OPTARG",
    "output": "after=3:a:val\n",
    "status": 0,
    "error": false
  },
  {
    "source": "getopts :a o -z; echo status=$? o=$o arg=$OPTARG ind=$OPTIND",
    "output": "status=0 o=? arg=z ind=2\n",
    "status": 0,
    "error": false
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
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { directories: execution.directories, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    assert.equal(execution.result.stderr.length > 0, entry.error, new TextDecoder().decode(execution.result.stderr));
  } finally { await fs.destroy(); }
});
