import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. Reference shells are never run in the test suite.
const cases = [
  {
    "source": "export BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; inspect BASH_SUBSHELL & wait",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (inspect BASH_SUBSHELL) | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export LINENO; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; f(){ inspect BASH_SUBSHELL; }; f | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export LINENO\n\n\ninspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=4\n",
    "stderr": ""
  },
  {
    "source": "export LINENO\nprintf \"%s\\n\" \"$LINENO\"\ninspect LINENO | cat",
    "status": 0,
    "stdout": "2\nLINENO=3\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (printf \"%s\\n\" \"$BASH_SUBSHELL\"; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "9\nBASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (export BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL; BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=0\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (BASH_SUBSHELL=4; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; f(){ local BASH_SUBSHELL=5; inspect BASH_SUBSHELL | cat; }; f; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=5\nBASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "declare -x BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=0\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (declare -x BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; declare -x BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "declare -gx BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=0\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (declare -gx BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; declare -gx BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "typeset -x BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=0\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (typeset -x BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; typeset -x BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "readonly BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (readonly BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; readonly BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "declare -rx BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=0\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (declare -rx BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; declare -rx BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "declare -ix BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=0\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (declare -ix BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; declare -ix BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; (export BASH_SUBSHELL; inspect BASH_SUBSHELL | cat)",
    "status": 0,
    "stdout": "BASH_SUBSHELL=9\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; export BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; declare BASH_SUBSHELL=4; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "set -a; BASH_SUBSHELL=8; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; f(){ local BASH_SUBSHELL=4; declare -gx BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat; }; f; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\nBASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; declare BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; declare BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; declare -x BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; readonly BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=6\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; export -n BASH_SUBSHELL; export BASH_SUBSHELL; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; set -a; BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=8\n",
    "stderr": ""
  },
  {
    "source": "export BASH_SUBSHELL=8; BASH_SUBSHELL=4; set -a; declare BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=4\n",
    "stderr": ""
  },
  {
    "source": "set -a; BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -a; declare BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "BASH_SUBSHELL=0\n",
    "stderr": ""
  },
  {
    "source": "set -a; readonly BASH_SUBSHELL=6; inspect BASH_SUBSHELL | cat",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "export LINENO=8; LINENO=4; declare LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "export LINENO=8; LINENO=4; declare LINENO; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "export LINENO=8; LINENO=4; declare -x LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "export LINENO=8; LINENO=4; readonly LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "export LINENO=8; LINENO=4; export -n LINENO; export LINENO; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "export LINENO=8; LINENO=4; set -a; LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "export LINENO=8; LINENO=4; set -a; declare LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "set -a; LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "set -a; declare LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "LINENO=1\n",
    "stderr": ""
  },
  {
    "source": "set -a; readonly LINENO=6; inspect LINENO | cat",
    "status": 0,
    "stdout": "",
    "stderr": ""
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`dynamic exports ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'inspect', execute: async context => {
    for (const name of context.args) if (context.env[name] !== undefined) await context.stdout.write(new TextEncoder().encode(name + '=' + context.env[name] + '\n'));
    return { exitCode: 0 };
  } }, { name: 'cat', execute: async context => {
    if (!context.args.length) for await (const bytes of context.stdin) await context.stdout.write(bytes);
    for (const path of context.args) {
      const file = await openFuseFile(context.fs, path, { flag: 'r' });
      try {
        for (;;) {
          const bytes = await context.fs.read(file.ino, file.fh, 0n, 1);
          if (!bytes.length) break;
          await context.stdout.write(bytes);
        }
      } finally { await file.release(); }
    }
    return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1200; count++) {
      const event = await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
