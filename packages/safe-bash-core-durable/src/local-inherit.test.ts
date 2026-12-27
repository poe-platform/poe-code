import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results; diagnostic source prefixes are omitted.
const cases = [
  {
    "source": "x=outer; f(){ local -I x; printf \"%s:%s\\n\" \"$x\" \"${x@a}\"; x=inner; }; f; declare -p x",
    "stdout": "outer:\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "unset x; f(){ local -I x; declare -p x; printf \"%s\\n\" \"${x-unset}\"; }; f; declare -p x",
    "stdout": "declare -- x\nunset\n",
    "stderr": "declare: x: not found\n",
    "status": 1
  },
  {
    "source": "declare x; f(){ local -I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x+=tail; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"outertail\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=7; f(){ local -I x; x+=2; declare -p x; }; f; declare -p x",
    "stdout": "declare -i x=\"9\"\ndeclare -i x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -x x=outer; f(){ local -I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -x x=\"outer\"\ndeclare -x x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=([2]=two [5]=five); f(){ local -I x; x[2]=changed; declare -p x; }; f; declare -p x",
    "stdout": "declare -a x=([2]=\"changed\" [5]=\"five\")\ndeclare -a x=([2]=\"two\" [5]=\"five\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([key]=value); f(){ local -I x; x[key]=changed; declare -p x; }; f; declare -p x",
    "stdout": "declare -A x=([key]=\"changed\" )\ndeclare -A x=([key]=\"value\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "target=outer; declare -n x=target; f(){ local -I x; declare -p x; x=inner; printf \"%s\\n\" \"$target\"; }; f; declare -p x",
    "stdout": "declare -- x=\"target\"\nouter\ndeclare -n x=\"target\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "readonly x=outer; f(){ local -I x; printf \"status=%s\\n\" \"$?\"; declare -p x; }; f; declare -p x",
    "stdout": "status=1\ndeclare -r x=\"outer\"\ndeclare -r x=\"outer\"\n",
    "stderr": "local: x: readonly variable\n",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local x=first; local -I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"first\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local x; local -I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local +I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I +I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=7; f(){ local -Ii x; x+=2; declare -p x; }; f; declare -p x",
    "stdout": "declare -i x=\"9\"\ndeclare -- x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -Ix x; declare -p x; }; f; declare -p x",
    "stdout": "declare -x x=\"outer\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -Ir x; declare -p x; }; f; declare -p x",
    "stdout": "declare -r x=\"outer\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -Ia x; declare -p x; }; f; declare -p x",
    "stdout": "declare -a x=()\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -IA x; declare -p x; }; f; declare -p x",
    "stdout": "declare -A x=()\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x=([2]=two); f(){ local -IA x; printf \"status=%s\\n\" \"$?\"; declare -p x; }; f; declare -p x",
    "stdout": "status=1\ndeclare -a x=([2]=\"two\")\ndeclare -a x=([2]=\"two\")\n",
    "stderr": "local: x: cannot convert indexed to associative array\n",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I -n x; printf \"status=%s\\n\" \"$?\"; declare -p x; }; f; declare -p x",
    "stdout": "status=0\ndeclare -n x=\"outer\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x; declare -p x; }; x=temporary f; declare -p x",
    "stdout": "declare -x x=\"temporary\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local x=middle; g; declare -p x; }; g(){ local -I x; x+=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"middleinner\"\ndeclare -- x=\"middle\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; f(){ local -I BASHPID; [[ $BASHPID == \"$root\" ]] && printf same; ( [[ $BASHPID != \"$root\" ]] && printf child || printf inherited ); }; f",
    "stdout": "samechild",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local -I BASH_SUBSHELL; printf \"%s:\" \"$BASH_SUBSHELL\"; (printf \"%s:\" \"$BASH_SUBSHELL\"); }; f; printf \"%s\" \"$BASH_SUBSHELL\"",
    "stdout": "0:1:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; declare -I x; declare -p x",
    "stdout": "declare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ declare -gI x; x=changed; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ declare -I x; x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ typeset -I x; x=inner; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"inner\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(zero one); f(){ local -I x+=(two); declare -p x; }; f; declare -p x",
    "stdout": "declare -a x=([0]=\"zero\" [1]=\"one\" [2]=\"two\")\ndeclare -a x=([0]=\"zero\" [1]=\"one\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=(zero one); f(){ local -I x=(new); declare -p x; }; f; declare -p x",
    "stdout": "declare -a x=([0]=\"new\")\ndeclare -a x=([0]=\"zero\" [1]=\"one\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([old]=one); f(){ local -I x+=([new]=two); declare -p x; }; f; declare -p x",
    "stdout": "declare -A x=([new]=\"two\" [old]=\"one\" )\ndeclare -A x=([old]=\"one\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x=([old]=one); f(){ local -I x=([new]=two); declare -p x; }; f; declare -p x",
    "stdout": "declare -A x=([new]=\"two\" )\ndeclare -A x=([old]=\"one\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x[1]=two; declare -p x; }; f; declare -p x",
    "stdout": "declare -a x=([1]=\"two\")\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=7; f(){ local -I x+=2; declare -p x; }; f; declare -p x",
    "stdout": "declare -i x=\"9\"\ndeclare -i x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -i x=7; f(){ local -I +i x; x+=tail; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"7tail\"\ndeclare -i x=\"7\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -x x=outer; f(){ local -I +x x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -x x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a x; f(){ local -I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -a x\ndeclare -a x\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A x; f(){ local -I x; declare -p x; }; f; declare -p x",
    "stdout": "declare -A x\ndeclare -A x\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x; unset x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x; eval \"x=changed\"; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ eval \"local -I x\"; x=changed; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"changed\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I -- x; declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"outer\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x; local -I; }; f",
    "stdout": "declare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local -I BASH_SUBSHELL; BASH_SUBSHELL=5; printf \"%s:\" \"$BASH_SUBSHELL\"; (printf \"%s:\" \"$BASH_SUBSHELL\"); }; f; printf \"%s\" \"$BASH_SUBSHELL\"",
    "stdout": "5:6:5",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local -I LINENO; printf \"%s\" \"$LINENO\"; }; f",
    "stdout": "1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; f(){ local -I BASHPID=99; [[ $BASHPID == \"$root\" ]] && printf same; ( [[ $BASHPID != \"$root\" && $BASHPID != 99 ]] && printf child ); }; f; [[ $BASHPID == \"$root\" ]] && printf restored",
    "stdout": "samechildrestored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "OPTIND=3; f(){ local -I OPTIND; declare -p OPTIND; OPTIND=2; }; f; declare -p OPTIND",
    "stdout": "declare -i OPTIND=\"3\"\ndeclare -i OPTIND=\"3\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x; (x=child; declare -p x); declare -p x; }; f; declare -p x",
    "stdout": "declare -- x=\"child\"\ndeclare -- x=\"outer\"\ndeclare -- x=\"outer\"\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x; printf \"%s\" \"$x\"; }; value=$(f); printf \"%s:%s\" \"$value\" \"$x\"",
    "stdout": "outer:outer",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I x; printf \"%s\" \"$x\"; }; f | { read -r value; printf \"%s\" \"$value\"; }; printf \":%s\" \"$x\"",
    "stdout": "outer:outer",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; f(){ local -I BASHPID; unset BASHPID; BASHPID=99; [[ $BASHPID == \"$root\" ]] && printf same; }; f; [[ $BASHPID == \"$root\" ]] && printf restored",
    "stdout": "samerestored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "x=outer; f(){ local -I -; set -e; local -I x; declare -p x; }; f; printf \"%s\" \"${-//[sh]/}\"",
    "stdout": "declare -- x=\"outer\"\nB",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; f(){ local -I BASHPID; unset BASHPID; [[ $BASHPID == \"$root\" ]] && printf same; printf \":%s:\" \"${BASHPID@a}\"; BASHPID=99; [[ $BASHPID == \"$root\" ]] && printf ignored; }; f",
    "stdout": ":i:ignored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local -I LINENO; unset LINENO; printf \"%s:\" \"${LINENO-unset}\"; LINENO=99; printf \"%s\" \"$LINENO\"; }; f",
    "stdout": "unset:1",
    "stderr": "",
    "status": 0
  },
  {
    "source": "f(){ local -I BASH_SUBSHELL; unset BASH_SUBSHELL; printf \"%s:\" \"${BASH_SUBSHELL-unset}\"; BASH_SUBSHELL=99; printf \"%s\" \"$BASH_SUBSHELL\"; }; f; printf \":%s\" \"$BASH_SUBSHELL\"",
    "stdout": "unset:99:99",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; f(){ local -I BASHPID; unset BASHPID; declare -p BASHPID; }; f",
    "stdout": "declare -i BASHPID\n",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`inherited local declaration ${index}, restore=${restore}`, async () => {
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
