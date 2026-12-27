import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostic source prefixes are omitted.
const cases = [
  {
    "source": "shopt -p localvar_inherit; printf \"status=%s\" \"$?\"",
    "stdout": "shopt -u localvar_inherit\nstatus=1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_inherit; shopt -p localvar_inherit; shopt -u localvar_inherit; shopt -q localvar_inherit; printf \"status=%s\" \"$?\"",
    "stdout": "shopt -s localvar_inherit\nstatus=1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; f(){ local x; printf \"%s:\" \"$x\"; x=inner; }; f; printf \"%s\" \"$x\"",
    "stdout": "outer:outer",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; f(){ local x+=tail; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"outertail\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=7; shopt -s localvar_inherit; f(){ local x; x+=2; declare -p x; }; f; declare -p x",
    "stdout": "declare -i x=\"9\"\ndeclare -i x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(zero one); shopt -s localvar_inherit; f(){ local x+=(two); declare -p x; }; f; declare -p x",
    "stdout": "declare -a x=([0]=\"zero\" [1]=\"one\" [2]=\"two\")\ndeclare -a x=([0]=\"zero\" [1]=\"one\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=value); shopt -s localvar_inherit; f(){ local x; x[key]=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -A x=([key]=\"inner\" )\ndeclare -A x=([key]=\"value\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "target=outer; declare -n x=target; shopt -s localvar_inherit; f(){ local x; declare -p x; x=inner; }; f; declare -p x target",
    "stdout": "declare -- x=\"target\"\ndeclare -n x=\"target\"\ndeclare -- target=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; f(){ shopt -u localvar_inherit; local x; printf \"%s\" \"${x-unset}\"; }; f; shopt -p localvar_inherit",
    "stdout": "unsetshopt -u localvar_inherit\n",
    "stderr": "",
    "status": 1
  },
  {
    "source": "x=outer; f(){ shopt -s localvar_inherit; local x; printf \"%s\" \"$x\"; }; f; shopt -p localvar_inherit",
    "stdout": "outershopt -s localvar_inherit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; (shopt -u localvar_inherit; shopt -p localvar_inherit); shopt -p localvar_inherit",
    "stdout": "shopt -u localvar_inherit\nshopt -s localvar_inherit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_inherit; value=$(shopt -p localvar_inherit; shopt -u localvar_inherit); printf \"%s\\n\" \"$value\"; shopt -p localvar_inherit",
    "stdout": "shopt -s localvar_inherit\nshopt -s localvar_inherit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_inherit; { shopt -p localvar_inherit; shopt -u localvar_inherit; } | { read -r value; printf \"%s\\n\" \"$value\"; }; shopt -p localvar_inherit",
    "stdout": "shopt -s localvar_inherit\nshopt -s localvar_inherit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "shopt -s localvar_inherit; { shopt -p localvar_inherit; shopt -u localvar_inherit; } & wait; shopt -p localvar_inherit",
    "stdout": "shopt -s localvar_inherit\nshopt -s localvar_inherit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local -; shopt -s localvar_inherit; }; f; shopt -p localvar_inherit",
    "stdout": "shopt -s localvar_inherit\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; f(){ local x=middle; g; declare -p x; }; g(){ local x; x+=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"middleinner\"\ndeclare -- x=\"middle\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; shopt -s localvar_inherit; f(){ local BASHPID; [[ $BASHPID == \"$root\" ]] && printf same; ( [[ $BASHPID != \"$root\" ]] && printf child ); }; f",
    "stdout": "samechild",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; f(){ local x; unset x; local x; printf \"%s\" \"${x-unset}\"; }; f",
    "stdout": "unset",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -u localvar_inherit; f(){ local -I x; printf \"%s\" \"$x\"; }; f",
    "stdout": "outer",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; f(){ declare x; x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; shopt -s localvar_inherit; f(){ typeset x; x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`localvar_inherit ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
