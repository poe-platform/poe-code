import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; no reference processes run in tests.
// The signal fixture delivers USR1 through the host instead of a native process id.
const cases = [
  {
    "source": "declare -p FUNCNAME; f(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\ndeclare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "FUNCNAME=x; declare -p FUNCNAME; f(){ declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME\ndeclare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ FUNCNAME=x; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ local FUNCNAME; declare -p FUNCNAME; g; }; g(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME=([0]=\"g\" [1]=\"f\")\ndeclare -a FUNCNAME\n",
    "stderr": "local: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local FUNCNAME=x; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "local: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local -a FUNCNAME=(a b); declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "f: FUNCNAME: variable may not be assigned value\nlocal: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ unset FUNCNAME; FUNCNAME=x; declare -p FUNCNAME; g; }; g(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -- FUNCNAME=\"x\"\ndeclare -- FUNCNAME=\"x\"\ndeclare -- FUNCNAME=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local FUNCNAME; unset FUNCNAME; declare -p FUNCNAME; g; }; g(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 1,
    "stdout": "",
    "stderr": "local: FUNCNAME: variable may not be assigned value\ndeclare: FUNCNAME: not found\ndeclare: FUNCNAME: not found\ndeclare: FUNCNAME: not found\n"
  },
  {
    "source": "f(){ unset \"FUNCNAME[0]\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"FUNCNAME[@]\"; declare -p FUNCNAME; g; }; g(){ declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=()\ndeclare -a FUNCNAME=([0]=\"g\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g FUNCNAME=x; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly FUNCNAME; FUNCNAME=x; declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 1,
    "stdout": "",
    "stderr": "FUNCNAME: readonly variable\n"
  },
  {
    "source": "f(){ declare -A FUNCNAME; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "declare: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ export FUNCNAME=x; declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -ax FUNCNAME=([0]=\"f\")\ndeclare -ax FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -i FUNCNAME; declare -p FUNCNAME; g; }; g(){ declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME=([0]=\"g\" [1]=\"f\")\n",
    "stderr": "declare: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ declare -n FUNCNAME=target; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "declare: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "unset FUNCNAME; f(){ local FUNCNAME=x; g; }; g(){ declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -- FUNCNAME=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ trap 'declare -p FUNCNAME' USR1; signal; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; source <(printf \"f\\n\")",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\" [1]=\"source\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ (declare -p FUNCNAME); x=$(declare -p FUNCNAME); printf \"%s\\n\" \"$x\"; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; g(){ f | f; }; g",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\" [1]=\"g\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; coproc f; wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ g; declare -p FUNCNAME; }; g(){ unset \"FUNCNAME[0]\"; declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([1]=\"f\")\ndeclare -a FUNCNAME=()\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"FUNCNAME[0]\"; g; declare -p FUNCNAME; }; g(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"g\")\ndeclare -a FUNCNAME=()\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ g; declare -p FUNCNAME; }; g(){ unset \"FUNCNAME[1]\"; declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"g\")\ndeclare -a FUNCNAME=()\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ FUNCNAME+=(x y); declare -p FUNCNAME; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ FUNCNAME=(x y); declare -p FUNCNAME; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ FUNCNAME[4]=x; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a FUNCNAME <<< \"x y\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v \"FUNCNAME[0]\" x; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t FUNCNAME <<< \"x\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare +a FUNCNAME; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "declare: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ local -x FUNCNAME; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "local: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; FUNCNAME=x f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; FUNCNAME=x eval f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; export FUNCNAME; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -ax FUNCNAME=([0]=\"f\")\ndeclare -ax FUNCNAME\n",
    "stderr": ""
  }
,

  {
    "source": "declare -p FUNCNAME; declare -i FUNCNAME; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\ndeclare -ai FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "declare -n FUNCNAME=target; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\n",
    "stderr": "declare: FUNCNAME: reference variable cannot be an array\n"
  },
  {
    "source": "declare -A FUNCNAME; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\n",
    "stderr": "declare: FUNCNAME: cannot convert indexed to associative array\n"
  },
  {
    "source": "declare -a FUNCNAME=x; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "declare -g FUNCNAME=x; f(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -i FUNCNAME; declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -ai FUNCNAME=([0]=\"f\")\ndeclare -ai FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -A FUNCNAME; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "declare: FUNCNAME: cannot convert indexed to associative array\n"
  },
  {
    "source": "f(){ declare -g -n FUNCNAME=target; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "declare: FUNCNAME: reference variable cannot be an array\n"
  },
  {
    "source": "declare +a FUNCNAME; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\n",
    "stderr": "declare: FUNCNAME: cannot destroy array variables in this way\n"
  },
  {
    "source": "declare +A FUNCNAME; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -p FUNCNAME; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "local: FUNCNAME: not found\n"
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; g(){ FUNCNAME=x f; declare -p FUNCNAME; }; g; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\" [1]=\"g\")\ndeclare -a FUNCNAME=([0]=\"g\")\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ local FUNCNAME=x; g; }; g(){ declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"g\" [1]=\"f\")\n",
    "stderr": "local: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ ((FUNCNAME[0]=9)); declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ let \"FUNCNAME[0]=9\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=FUNCNAME; ref=x; printf -v ref x; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=FUNCNAME; unset ref; g; }; g(){ declare -p FUNCNAME; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: FUNCNAME: not found\n"
  },
  {
    "source": "f(){ readonly FUNCNAME; g; declare -p FUNCNAME; }; g(){ declare -p FUNCNAME; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -ar FUNCNAME=([0]=\"g\" [1]=\"f\")\ndeclare -ar FUNCNAME=([0]=\"f\")\ndeclare -ar FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset FUNCNAME; return 3; }; f; declare -p FUNCNAME",
    "status": 1,
    "stdout": "",
    "stderr": "declare: FUNCNAME: not found\n"
  },
  {
    "source": "f(){ g; }; g(){ return 3; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ (unset FUNCNAME); declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ for FUNCNAME in a b; do declare -p FUNCNAME; done; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ read FUNCNAME <<< x; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t -C 'declare -p FUNCNAME; :' -c 1 values <<< x; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ FUNCNAME=(a); }; f || printf ok",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ (FUNCNAME=(a)); declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -a FUNCNAME=(); declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "f: FUNCNAME: variable may not be assigned value\nlocal: FUNCNAME: variable may not be assigned value\n"
  },
  {
    "source": "f(){ FUNCNAME[4]=x; g; declare -p FUNCNAME; }; g(){ declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"g\" [1]=\"f\")\ndeclare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"FUNCNAME[*]\"; declare -p FUNCNAME; g; }; g(){ declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=()\ndeclare -a FUNCNAME=([0]=\"g\")\n",
    "stderr": ""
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
  }
,

  {
    "source": "f(){ select FUNCNAME in x; do declare -p FUNCNAME; break; done; declare -p FUNCNAME; }; f <<< 1",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"FUNCNAME[0]\"; select FUNCNAME in x; do declare -p FUNCNAME; break; done; }; f <<< 1",
    "status": 1,
    "stdout": "",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"FUNCNAME[0]\"; printf \"%s\\n\" \"${FUNCNAME:=x}\"; declare -p FUNCNAME; }; f",
    "status": 1,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ read FUNCNAME <<< x; printf \"%s\\n\" \"$?\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"FUNCNAME[0]\"; read FUNCNAME <<< x; printf \"%s\\n\" \"$?\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a FUNCNAME=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"FUNCNAME[@]\"; return 3; }; f; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ FUNCNAME=x eval 'unset FUNCNAME'; declare -p FUNCNAME; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: FUNCNAME: not found\n"
  },
  {
    "source": "f(){ FUNCNAME=x g; declare -p FUNCNAME; }; g(){ unset FUNCNAME; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: FUNCNAME: not found\n"
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; FUNCNAME=x source <(printf f); declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\" [1]=\"source\")\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p FUNCNAME; }; FUNCNAME=x mapfile -t -C f -c 1 values <<< x; declare -p FUNCNAME",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\ndeclare -a FUNCNAME\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a FUNCNAME <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v FUNCNAME x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t FUNCNAME <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"FUNCNAME[0]\"; ((FUNCNAME=9)); printf \"%s\\n\" \"$?\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a FUNCNAME=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"FUNCNAME[0]\"; printf -v FUNCNAME x; printf \"%s\\n\" \"$?\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "1\ndeclare -a FUNCNAME=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ for FUNCNAME in a; do :; done; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "1\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly FUNCNAME; unset FUNCNAME; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -ar FUNCNAME=([0]=\"f\")\n",
    "stderr": "unset: FUNCNAME: cannot unset: readonly variable\n"
  },
  {
    "source": "f(){ readonly FUNCNAME; unset \"FUNCNAME[0]\"; declare -p FUNCNAME; }; f",
    "status": 0,
    "stdout": "declare -ar FUNCNAME=([0]=\"f\")\n",
    "stderr": "unset: FUNCNAME: cannot unset: readonly variable\n"
  },
  {
    "source": "f(){ declare -n ref=FUNCNAME; for ref in a; do declare -p FUNCNAME; done; }; f",
    "status": 0,
    "stdout": "declare -a FUNCNAME=([0]=\"f\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=FUNCNAME; select ref in a; do declare -p FUNCNAME; break; done; }; f <<< 1",
    "status": 1,
    "stdout": "",
    "stderr": "1) a\n#? "
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`function stack ${index}, restore=${restore}`, async () => {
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
