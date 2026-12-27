import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. Reference shells are never run in the test suite.
const cases = [
  {
    "source": "declare -p BASH_SUBSHELL; f(){ declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "BASH_SUBSHELL=x; declare -p BASH_SUBSHELL; f(){ declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SUBSHELL=x; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL; declare -p BASH_SUBSHELL; g; }; g(){ declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL\ndeclare -- BASH_SUBSHELL\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL=x; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -a BASH_SUBSHELL=(a b); declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"a\" [1]=\"b\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset BASH_SUBSHELL; BASH_SUBSHELL=x; declare -p BASH_SUBSHELL; g; }; g(){ declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"x\"\ndeclare -- BASH_SUBSHELL=\"x\"\ndeclare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL; unset BASH_SUBSHELL; declare -p BASH_SUBSHELL; g; }; g(){ declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL\ndeclare -- BASH_SUBSHELL\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[0]\"; declare -p BASH_SUBSHELL; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: BASH_SUBSHELL: not found\n"
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[@]\"; declare -p BASH_SUBSHELL; g; }; g(){ declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": "unset: BASH_SUBSHELL: not an array variable\n"
  },
  {
    "source": "f(){ declare -g BASH_SUBSHELL=x; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly BASH_SUBSHELL; BASH_SUBSHELL=x; declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 1,
    "stdout": "",
    "stderr": "BASH_SUBSHELL: readonly variable\n"
  },
  {
    "source": "f(){ declare -A BASH_SUBSHELL; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -A BASH_SUBSHELL\n",
    "stderr": ""
  },
  {
    "source": "f(){ export BASH_SUBSHELL=x; declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -x BASH_SUBSHELL=\"0\"\ndeclare -x BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -i BASH_SUBSHELL; declare -p BASH_SUBSHELL; g; }; g(){ declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -i BASH_SUBSHELL\ndeclare -i BASH_SUBSHELL\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n BASH_SUBSHELL=target; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -n BASH_SUBSHELL=\"target\"\n",
    "stderr": ""
  },
  {
    "source": "unset BASH_SUBSHELL; f(){ local BASH_SUBSHELL=x; g; }; g(){ declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ trap 'declare -p BASH_SUBSHELL' USR1; signal; }; f",
    "status": 127,
    "stdout": "",
    "stderr": "signal: command not found\n"
  },
  {
    "source": "f(){ (declare -p BASH_SUBSHELL); x=$(declare -p BASH_SUBSHELL); printf \"%s\\n\" \"$x\"; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"1\"\ndeclare -- BASH_SUBSHELL=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SUBSHELL; }; g(){ f | f; }; g",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SUBSHELL; }; coproc f; wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ g; declare -p BASH_SUBSHELL; }; g(){ unset \"BASH_SUBSHELL[0]\"; declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 1,
    "stdout": "",
    "stderr": "declare: BASH_SUBSHELL: not found\ndeclare: BASH_SUBSHELL: not found\ndeclare: BASH_SUBSHELL: not found\n"
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[0]\"; g; declare -p BASH_SUBSHELL; }; g(){ declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 1,
    "stdout": "",
    "stderr": "declare: BASH_SUBSHELL: not found\ndeclare: BASH_SUBSHELL: not found\ndeclare: BASH_SUBSHELL: not found\n"
  },
  {
    "source": "f(){ g; declare -p BASH_SUBSHELL; }; g(){ unset \"BASH_SUBSHELL[1]\"; declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": "unset: BASH_SUBSHELL: not an array variable\n"
  },
  {
    "source": "f(){ BASH_SUBSHELL+=(x y); declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"0\" [1]=\"x\" [2]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SUBSHELL=(x y); declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"x\" [1]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SUBSHELL[4]=x; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"0\" [4]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a BASH_SUBSHELL <<< \"x y\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"x\" [1]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v \"BASH_SUBSHELL[0]\" x; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t BASH_SUBSHELL <<< \"x\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare +a BASH_SUBSHELL; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -x BASH_SUBSHELL; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -x BASH_SUBSHELL\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SUBSHELL; }; BASH_SUBSHELL=x f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -x BASH_SUBSHELL=\"x\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SUBSHELL; }; BASH_SUBSHELL=x eval f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -x BASH_SUBSHELL=\"x\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SUBSHELL; }; export BASH_SUBSHELL; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -x BASH_SUBSHELL=\"0\"\ndeclare -x BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "declare -p BASH_SUBSHELL; declare -i BASH_SUBSHELL; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -i BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n BASH_SUBSHELL=target; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -n BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "declare -A BASH_SUBSHELL; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -A BASH_SUBSHELL=([0]=\"0\" )\n",
    "stderr": ""
  },
  {
    "source": "declare -a BASH_SUBSHELL=x; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "declare -g BASH_SUBSHELL=x; f(){ declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -i BASH_SUBSHELL; declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -i BASH_SUBSHELL=\"0\"\ndeclare -i BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -A BASH_SUBSHELL; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -A BASH_SUBSHELL=([0]=\"0\" )\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -n BASH_SUBSHELL=target; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -n BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "declare +a BASH_SUBSHELL; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "declare +A BASH_SUBSHELL; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -p BASH_SUBSHELL; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "local: BASH_SUBSHELL: not found\n"
  },
  {
    "source": "f(){ declare -p BASH_SUBSHELL; }; g(){ BASH_SUBSHELL=x f; declare -p BASH_SUBSHELL; }; g; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -x BASH_SUBSHELL=\"x\"\ndeclare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SUBSHELL=x; g; }; g(){ declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ ((BASH_SUBSHELL[0]=9)); declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ let \"BASH_SUBSHELL[0]=9\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_SUBSHELL; ref=x; printf -v ref x; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_SUBSHELL; unset ref; g; }; g(){ declare -p BASH_SUBSHELL; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: BASH_SUBSHELL: not found\n"
  },
  {
    "source": "f(){ readonly BASH_SUBSHELL; g; declare -p BASH_SUBSHELL; }; g(){ declare -p BASH_SUBSHELL; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -r BASH_SUBSHELL=\"0\"\ndeclare -r BASH_SUBSHELL=\"0\"\ndeclare -r BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset BASH_SUBSHELL; return 3; }; f; declare -p BASH_SUBSHELL",
    "status": 1,
    "stdout": "",
    "stderr": "declare: BASH_SUBSHELL: not found\n"
  },
  {
    "source": "f(){ g; }; g(){ return 3; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ (unset BASH_SUBSHELL); declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ for BASH_SUBSHELL in a b; do declare -p BASH_SUBSHELL; done; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ read BASH_SUBSHELL <<< x; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t -C 'declare -p BASH_SUBSHELL; :' -c 1 values <<< x; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SUBSHELL=(a); }; f || printf ok",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ (BASH_SUBSHELL=(a)); declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -a BASH_SUBSHELL=(); declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SUBSHELL[4]=x; g; declare -p BASH_SUBSHELL; }; g(){ declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SUBSHELL=([0]=\"0\" [4]=\"x\")\ndeclare -a BASH_SUBSHELL=([0]=\"0\" [4]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[*]\"; declare -p BASH_SUBSHELL; g; }; g(){ declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": "unset: BASH_SUBSHELL: not an array variable\n"
  },
  {
    "source": "x=(a); declare +a x; declare -p x",
    "status": 0,
    "stdout": "declare -a x=([0]=\"a\")\n",
    "stderr": "declare: x: cannot destroy array variables in this way\n"
  },
  {
    "source": "declare +a x; declare -p x",
    "status": 0,
    "stdout": "declare -- x\n",
    "stderr": ""
  },
  {
    "source": "x=hi; declare +A x; declare -p x",
    "status": 0,
    "stdout": "declare -- x=\"hi\"\n",
    "stderr": ""
  },
  {
    "source": "declare -A x=([a]=b); declare +A x; declare -p x",
    "status": 0,
    "stdout": "declare -A x=([a]=\"b\" )\n",
    "stderr": "declare: x: cannot destroy array variables in this way\n"
  },
  {
    "source": "f(){ select BASH_SUBSHELL in x; do declare -p BASH_SUBSHELL; break; done; declare -p BASH_SUBSHELL; }; f <<< 1",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[0]\"; select BASH_SUBSHELL in x; do declare -p BASH_SUBSHELL; break; done; }; f <<< 1",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[0]\"; printf \"%s\\n\" \"${BASH_SUBSHELL:=x}\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "x\ndeclare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ read BASH_SUBSHELL <<< x; printf \"%s\\n\" \"$?\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[0]\"; read BASH_SUBSHELL <<< x; printf \"%s\\n\" \"$?\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[@]\"; return 3; }; f; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": "unset: BASH_SUBSHELL: not an array variable\n"
  },
  {
    "source": "f(){ BASH_SUBSHELL=x eval 'unset BASH_SUBSHELL'; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SUBSHELL=x g; declare -p BASH_SUBSHELL; }; g(){ unset BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SUBSHELL; }; BASH_SUBSHELL=x mapfile -t -C f -c 1 values <<< x; declare -p BASH_SUBSHELL",
    "status": 0,
    "stdout": "declare -x BASH_SUBSHELL=\"x\"\ndeclare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a BASH_SUBSHELL <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v BASH_SUBSHELL x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t BASH_SUBSHELL <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[0]\"; ((BASH_SUBSHELL=9)); printf \"%s\\n\" \"$?\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- BASH_SUBSHELL=\"9\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SUBSHELL[0]\"; printf -v BASH_SUBSHELL x; printf \"%s\\n\" \"$?\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- BASH_SUBSHELL=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ for BASH_SUBSHELL in a; do :; done; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly BASH_SUBSHELL; unset BASH_SUBSHELL; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -r BASH_SUBSHELL=\"0\"\n",
    "stderr": "unset: BASH_SUBSHELL: cannot unset: readonly variable\n"
  },
  {
    "source": "f(){ readonly BASH_SUBSHELL; unset \"BASH_SUBSHELL[0]\"; declare -p BASH_SUBSHELL; }; f",
    "status": 0,
    "stdout": "declare -r BASH_SUBSHELL=\"0\"\n",
    "stderr": "unset: BASH_SUBSHELL: cannot unset: readonly variable\n"
  },
  {
    "source": "f(){ declare -n ref=BASH_SUBSHELL; for ref in a; do declare -p BASH_SUBSHELL; done; }; f",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_SUBSHELL; select ref in a; do declare -p BASH_SUBSHELL; break; done; }; f <<< 1",
    "status": 0,
    "stdout": "declare -- BASH_SUBSHELL=\"0\"\n",
    "stderr": "1) a\n#? "
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`subshell binding ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', execute: async context => {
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
  let execution = new DurableExecution(fixture.source, { fs, commands });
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
