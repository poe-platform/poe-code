import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; no reference processes run in tests.
// The signal fixture delivers USR1 through the host instead of a native process id.
const cases = [
  {
    "source": "declare -p BASH_SOURCE; f(){ declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\ndeclare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "BASH_SOURCE=x; declare -p BASH_SOURCE; f(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SOURCE=x; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SOURCE; declare -p BASH_SOURCE; g; }; g(){ declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": "local: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local BASH_SOURCE=x; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "local: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local -a BASH_SOURCE=(a b); declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "f: BASH_SOURCE: variable may not be assigned value\nlocal: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ unset BASH_SOURCE; BASH_SOURCE=x; declare -p BASH_SOURCE; g; }; g(){ declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ local BASH_SOURCE; unset BASH_SOURCE; declare -p BASH_SOURCE; g; }; g(){ declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": "local: BASH_SOURCE: variable may not be assigned value\nunset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[0]\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[@]\"; declare -p BASH_SOURCE; g; }; g(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ declare -g BASH_SOURCE=x; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly BASH_SOURCE; BASH_SOURCE=x; declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 1,
    "stdout": "",
    "stderr": "BASH_SOURCE: readonly variable\n"
  },
  {
    "source": "f(){ declare -A BASH_SOURCE; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "declare: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ export BASH_SOURCE=x; declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -ax BASH_SOURCE=([0]=\"environment\")\ndeclare -ax BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -i BASH_SOURCE; declare -p BASH_SOURCE; g; }; g(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\n",
    "stderr": "declare: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ declare -n BASH_SOURCE=target; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "declare: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "unset BASH_SOURCE; f(){ local BASH_SOURCE=x; g; }; g(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\nlocal: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ trap 'declare -p BASH_SOURCE' USR1; signal; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ (declare -p BASH_SOURCE); x=$(declare -p BASH_SOURCE); printf \"%s\\n\" \"$x\"; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; g(){ f | f; }; g",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; coproc f; wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ g; declare -p BASH_SOURCE; }; g(){ unset \"BASH_SOURCE[0]\"; declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[0]\"; g; declare -p BASH_SOURCE; }; g(){ declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ g; declare -p BASH_SOURCE; }; g(){ unset \"BASH_SOURCE[1]\"; declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ BASH_SOURCE+=(x y); declare -p BASH_SOURCE; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SOURCE=(x y); declare -p BASH_SOURCE; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SOURCE[4]=x; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a BASH_SOURCE <<< \"x y\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v \"BASH_SOURCE[0]\" x; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t BASH_SOURCE <<< \"x\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare +a BASH_SOURCE; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "declare: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local -x BASH_SOURCE; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "local: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; BASH_SOURCE=x f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; BASH_SOURCE=x eval f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; export BASH_SOURCE; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -ax BASH_SOURCE=([0]=\"environment\")\ndeclare -ax BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "declare -p BASH_SOURCE; declare -i BASH_SOURCE; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\ndeclare -ai BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "declare -n BASH_SOURCE=target; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": "declare: BASH_SOURCE: reference variable cannot be an array\n"
  },
  {
    "source": "declare -A BASH_SOURCE; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": "declare: BASH_SOURCE: cannot convert indexed to associative array\n"
  },
  {
    "source": "declare -a BASH_SOURCE=x; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "declare -g BASH_SOURCE=x; f(){ declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -i BASH_SOURCE; declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -ai BASH_SOURCE=([0]=\"environment\")\ndeclare -ai BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -A BASH_SOURCE; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "declare: BASH_SOURCE: cannot convert indexed to associative array\n"
  },
  {
    "source": "f(){ declare -g -n BASH_SOURCE=target; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "declare: BASH_SOURCE: reference variable cannot be an array\n"
  },
  {
    "source": "declare +a BASH_SOURCE; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": "declare: BASH_SOURCE: cannot destroy array variables in this way\n"
  },
  {
    "source": "declare +A BASH_SOURCE; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -p BASH_SOURCE; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "local: BASH_SOURCE: not found\n"
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; g(){ BASH_SOURCE=x f; declare -p BASH_SOURCE; }; g; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ local BASH_SOURCE=x; g; }; g(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\n",
    "stderr": "local: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ ((BASH_SOURCE[0]=9)); declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ let \"BASH_SOURCE[0]=9\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_SOURCE; ref=x; printf -v ref x; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_SOURCE; unset ref; g; }; g(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\n",
    "stderr": "unset: ref: cannot unset\n"
  },
  {
    "source": "f(){ readonly BASH_SOURCE; g; declare -p BASH_SOURCE; }; g(){ declare -p BASH_SOURCE; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -ar BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -ar BASH_SOURCE=([0]=\"environment\")\ndeclare -ar BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset BASH_SOURCE; return 3; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ g; }; g(){ return 3; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ (unset BASH_SOURCE); declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ for BASH_SOURCE in a b; do declare -p BASH_SOURCE; done; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ read BASH_SOURCE <<< x; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t -C 'declare -p BASH_SOURCE; :' -c 1 values <<< x; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ BASH_SOURCE=(a); }; f || printf ok",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ (BASH_SOURCE=(a)); declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -a BASH_SOURCE=(); declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "f: BASH_SOURCE: variable may not be assigned value\nlocal: BASH_SOURCE: variable may not be assigned value\n"
  },
  {
    "source": "f(){ BASH_SOURCE[4]=x; g; declare -p BASH_SOURCE; }; g(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[*]\"; declare -p BASH_SOURCE; g; }; g(){ declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=([0]=\"environment\" [1]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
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
    "source": "f(){ select BASH_SOURCE in x; do declare -p BASH_SOURCE; break; done; declare -p BASH_SOURCE; }; f <<< 1",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[0]\"; select BASH_SOURCE in x; do declare -p BASH_SOURCE; break; done; }; f <<< 1",
    "status": 1,
    "stdout": "",
    "stderr": "unset: BASH_SOURCE: cannot unset\n1) x\n#? "
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[0]\"; printf \"%s\\n\" \"${BASH_SOURCE:=x}\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "environment\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ read BASH_SOURCE <<< x; printf \"%s\\n\" \"$?\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[0]\"; read BASH_SOURCE <<< x; printf \"%s\\n\" \"$?\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[@]\"; return 3; }; f; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=()\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ BASH_SOURCE=x eval 'unset BASH_SOURCE'; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ BASH_SOURCE=x g; declare -p BASH_SOURCE; }; g(){ unset BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ declare -p BASH_SOURCE; }; BASH_SOURCE=x mapfile -t -C f -c 1 values <<< x; declare -p BASH_SOURCE",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\ndeclare -a BASH_SOURCE=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a BASH_SOURCE <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v BASH_SOURCE x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t BASH_SOURCE <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[0]\"; ((BASH_SOURCE=9)); printf \"%s\\n\" \"$?\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ unset \"BASH_SOURCE[0]\"; printf -v BASH_SOURCE x; printf \"%s\\n\" \"$?\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ for BASH_SOURCE in a; do :; done; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly BASH_SOURCE; unset BASH_SOURCE; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -ar BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ readonly BASH_SOURCE; unset \"BASH_SOURCE[0]\"; declare -p BASH_SOURCE; }; f",
    "status": 0,
    "stdout": "declare -ar BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": "unset: BASH_SOURCE: cannot unset\n"
  },
  {
    "source": "f(){ declare -n ref=BASH_SOURCE; for ref in a; do declare -p BASH_SOURCE; done; }; f",
    "status": 0,
    "stdout": "declare -a BASH_SOURCE=([0]=\"environment\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=BASH_SOURCE; select ref in a; do declare -p BASH_SOURCE; break; done; }; f <<< 1",
    "status": 1,
    "stdout": "",
    "stderr": "1) a\n#? "
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`source stack ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'signal', execute: () => { execution.deliverSignal('USR1'); return { exitCode: 0 }; } }]);
  let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 4096 } });
  try {
    for (let count = 0; count < 2000; count++) {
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

const sourceVisibility = [
  {
    "source": "source /script",
    "body": "printf \"S:%s;\" \"${FUNCNAME[*]}\"; f() { printf \"F:%s;\" \"${FUNCNAME[*]}\"; }; f; printf \"S:%s;\" \"${FUNCNAME[*]}\"",
    "stdout": "S:;F:f source;S:;"
  },
  {
    "source": "f() { source /script; }; f",
    "body": "printf \"S:%s;\" \"${FUNCNAME[*]}\"; g() { printf \"G:%s;\" \"${FUNCNAME[*]}\"; }; g; printf \"S:%s;\" \"${FUNCNAME[*]}\"",
    "stdout": "S:source f;G:g source f;S:source f;"
  },
  {
    "source": "f() { :; }; f; source /script",
    "body": "printf \"S:%s;\" \"${FUNCNAME[*]}\"",
    "stdout": "S:;"
  },
  {
    "source": "source /script",
    "body": "source /inner; f() { source /inner; }; f; source /inner",
    "stdout": "I:;I:source f source;I:;"
  },
  {
    "source": "source /script",
    "body": "printf \"S:%s:%s:%s;\" \"${FUNCNAME[0]-unset}\" \"${#FUNCNAME[@]}\" \"${!FUNCNAME[@]}\"; g() { printf \"G:%s;\" \"${FUNCNAME[*]}\"; }; g",
    "stdout": "S:unset:0:;G:g source;"
  },
  {
    "source": "source /script",
    "body": "unset \"FUNCNAME[0]\";printf \"S:%s:%s:%s;\" \"${FUNCNAME[0]-unset}\" \"${#FUNCNAME[@]}\" \"${!FUNCNAME[@]}\"; g() { printf \"G:%s;\" \"${FUNCNAME[*]}\"; }; g",
    "stdout": "S:unset:0:;G:g;"
  },
  {
    "source": "source /script",
    "body": "unset \"FUNCNAME[@]\";printf \"S:%s:%s:%s;\" \"${FUNCNAME[0]-unset}\" \"${#FUNCNAME[@]}\" \"${!FUNCNAME[@]}\"; g() { printf \"G:%s;\" \"${FUNCNAME[*]}\"; }; g",
    "stdout": "S:unset:0:;G:g;"
  },
  {
    "source": "source /script",
    "body": "unset FUNCNAME;printf \"S:%s:%s:%s;\" \"${FUNCNAME[0]-unset}\" \"${#FUNCNAME[@]}\" \"${!FUNCNAME[@]}\"; g() { printf \"G:%s;\" \"${FUNCNAME[*]}\"; }; g",
    "stdout": "S:unset:0:;G:;"
  },
  {
    "source": "source /script",
    "body": "f() { unset \"FUNCNAME[0]\"; }; f;printf \"S:%s:%s:%s;\" \"${FUNCNAME[0]-unset}\" \"${#FUNCNAME[@]}\" \"${!FUNCNAME[@]}\"; g() { printf \"G:%s;\" \"${FUNCNAME[*]}\"; }; g",
    "stdout": "S:unset:0:;G:g;"
  }
];
for (const fixture of sourceVisibility) for (const restore of [false, true]) test(`source FUNCNAME visibility: ${fixture.source}, ${fixture.body}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    await writeFuseFile(fs, '/script', new TextEncoder().encode(fixture.body));
    await writeFuseFile(fs, '/inner', new TextEncoder().encode('printf "I:%s;" "${FUNCNAME[*]}"'));
    let execution = new DurableExecution(fixture.source, { fs, commands });
    if (!restore) await execution.run();
    else for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
