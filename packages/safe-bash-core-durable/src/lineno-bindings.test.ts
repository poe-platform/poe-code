import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results. The signal command delivers USR1 through the host.
const cases = [
  {
    "source": "declare -p LINENO; f(){ declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "LINENO=x; declare -p LINENO; f(){ declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ LINENO=x; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local LINENO; declare -p LINENO; g; }; g(){ declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO\ndeclare -- LINENO\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local LINENO=x; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -a LINENO=(a b); declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"a\" [1]=\"b\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset LINENO; LINENO=x; declare -p LINENO; g; }; g(){ declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"x\"\ndeclare -- LINENO=\"x\"\ndeclare -- LINENO=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local LINENO; unset LINENO; declare -p LINENO; g; }; g(){ declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO\ndeclare -- LINENO\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"LINENO[0]\"; declare -p LINENO; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: LINENO: not found\n"
  },
  {
    "source": "f(){ unset \"LINENO[@]\"; declare -p LINENO; g; }; g(){ declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": "unset: LINENO: not an array variable\n"
  },
  {
    "source": "f(){ declare -g LINENO=x; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly LINENO; LINENO=x; declare -p LINENO; }; f; declare -p LINENO",
    "status": 1,
    "stdout": "",
    "stderr": "LINENO: readonly variable\n"
  },
  {
    "source": "f(){ declare -A LINENO; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -A LINENO\n",
    "stderr": ""
  },
  {
    "source": "f(){ export LINENO=x; declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -x LINENO=\"1\"\ndeclare -x LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -i LINENO; declare -p LINENO; g; }; g(){ declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -i LINENO\ndeclare -i LINENO\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n LINENO=target; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -n LINENO=\"target\"\n",
    "stderr": ""
  },
  {
    "source": "unset LINENO; f(){ local LINENO=x; g; }; g(){ declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ trap 'declare -p LINENO' USR1; signal; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ (declare -p LINENO); x=$(declare -p LINENO); printf \"%s\\n\" \"$x\"; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p LINENO; }; g(){ f | f; }; g",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p LINENO; }; coproc f; wait",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ g; declare -p LINENO; }; g(){ unset \"LINENO[0]\"; declare -p LINENO; }; f; declare -p LINENO",
    "status": 1,
    "stdout": "",
    "stderr": "declare: LINENO: not found\ndeclare: LINENO: not found\ndeclare: LINENO: not found\n"
  },
  {
    "source": "f(){ unset \"LINENO[0]\"; g; declare -p LINENO; }; g(){ declare -p LINENO; }; f; declare -p LINENO",
    "status": 1,
    "stdout": "",
    "stderr": "declare: LINENO: not found\ndeclare: LINENO: not found\ndeclare: LINENO: not found\n"
  },
  {
    "source": "f(){ g; declare -p LINENO; }; g(){ unset \"LINENO[1]\"; declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": "unset: LINENO: not an array variable\n"
  },
  {
    "source": "f(){ LINENO+=(x y); declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"1\" [1]=\"x\" [2]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ LINENO=(x y); declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"x\" [1]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ LINENO[4]=x; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"1\" [4]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a LINENO <<< \"x y\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"x\" [1]=\"y\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v \"LINENO[0]\" x; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t LINENO <<< \"x\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare +a LINENO; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -x LINENO; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -x LINENO\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p LINENO; }; LINENO=x f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -x LINENO=\"x\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p LINENO; }; LINENO=x eval f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -x LINENO=\"x\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p LINENO; }; export LINENO; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -x LINENO=\"1\"\ndeclare -x LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "declare -p LINENO; declare -i LINENO; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -i LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "declare -n LINENO=target; declare -p LINENO",
    "status": 0,
    "stdout": "declare -n LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "declare -A LINENO; declare -p LINENO",
    "status": 0,
    "stdout": "declare -A LINENO=([0]=\"1\" )\n",
    "stderr": ""
  },
  {
    "source": "declare -a LINENO=x; declare -p LINENO",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "declare -g LINENO=x; f(){ declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -i LINENO; declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -i LINENO=\"1\"\ndeclare -i LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -A LINENO; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -A LINENO=([0]=\"1\" )\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -g -n LINENO=target; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -n LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "declare +a LINENO; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "declare +A LINENO; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -p LINENO; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "local: LINENO: not found\n"
  },
  {
    "source": "f(){ declare -p LINENO; }; g(){ LINENO=x f; declare -p LINENO; }; g; declare -p LINENO",
    "status": 0,
    "stdout": "declare -x LINENO=\"x\"\ndeclare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local LINENO=x; g; }; g(){ declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ ((LINENO[0]=9)); declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ let \"LINENO[0]=9\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"9\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=LINENO; ref=x; printf -v ref x; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=LINENO; unset ref; g; }; g(){ declare -p LINENO; }; f",
    "status": 1,
    "stdout": "",
    "stderr": "declare: LINENO: not found\n"
  },
  {
    "source": "f(){ readonly LINENO; g; declare -p LINENO; }; g(){ declare -p LINENO; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -r LINENO=\"1\"\ndeclare -r LINENO=\"1\"\ndeclare -r LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset LINENO; return 3; }; f; declare -p LINENO",
    "status": 1,
    "stdout": "",
    "stderr": "declare: LINENO: not found\n"
  },
  {
    "source": "f(){ g; }; g(){ return 3; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ (unset LINENO); declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ for LINENO in a b; do declare -p LINENO; done; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ read LINENO <<< x; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t -C 'declare -p LINENO; :' -c 1 values <<< x; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ LINENO=(a); }; f || printf ok",
    "status": 0,
    "stdout": "",
    "stderr": ""
  },
  {
    "source": "f(){ (LINENO=(a)); declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ local -a LINENO=(); declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=()\n",
    "stderr": ""
  },
  {
    "source": "f(){ LINENO[4]=x; g; declare -p LINENO; }; g(){ declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -a LINENO=([0]=\"1\" [4]=\"x\")\ndeclare -a LINENO=([0]=\"1\" [4]=\"x\")\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"LINENO[*]\"; declare -p LINENO; g; }; g(){ declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": "unset: LINENO: not an array variable\n"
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
    "source": "f(){ select LINENO in x; do declare -p LINENO; break; done; declare -p LINENO; }; f <<< 1",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"LINENO[0]\"; select LINENO in x; do declare -p LINENO; break; done; }; f <<< 1",
    "status": 0,
    "stdout": "declare -- LINENO=\"x\"\n",
    "stderr": "1) x\n#? "
  },
  {
    "source": "f(){ unset \"LINENO[0]\"; printf \"%s\\n\" \"${LINENO:=x}\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "x\ndeclare -- LINENO=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ read LINENO <<< x; printf \"%s\\n\" \"$?\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"LINENO[0]\"; read LINENO <<< x; printf \"%s\\n\" \"$?\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- LINENO=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"LINENO[@]\"; return 3; }; f; declare -p LINENO",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": "unset: LINENO: not an array variable\n"
  },
  {
    "source": "f(){ LINENO=x eval 'unset LINENO'; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ LINENO=x g; declare -p LINENO; }; g(){ unset LINENO; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -p LINENO; }; LINENO=x mapfile -t -C f -c 1 values <<< x; declare -p LINENO",
    "status": 0,
    "stdout": "declare -x LINENO=\"x\"\ndeclare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ read -a LINENO <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ printf -v LINENO x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ mapfile -t LINENO <<< x; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"LINENO[0]\"; ((LINENO=9)); printf \"%s\\n\" \"$?\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- LINENO=\"9\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ unset \"LINENO[0]\"; printf -v LINENO x; printf \"%s\\n\" \"$?\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "0\ndeclare -- LINENO=\"x\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ for LINENO in a; do :; done; printf \"%s\\n\" \"$?\"; }; f",
    "status": 0,
    "stdout": "0\n",
    "stderr": ""
  },
  {
    "source": "f(){ readonly LINENO; unset LINENO; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -r LINENO=\"1\"\n",
    "stderr": "unset: LINENO: cannot unset: readonly variable\n"
  },
  {
    "source": "f(){ readonly LINENO; unset \"LINENO[0]\"; declare -p LINENO; }; f",
    "status": 0,
    "stdout": "declare -r LINENO=\"1\"\n",
    "stderr": "unset: LINENO: cannot unset: readonly variable\n"
  },
  {
    "source": "f(){ declare -n ref=LINENO; for ref in a; do declare -p LINENO; done; }; f",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": ""
  },
  {
    "source": "f(){ declare -n ref=LINENO; select ref in a; do declare -p LINENO; break; done; }; f <<< 1",
    "status": 0,
    "stdout": "declare -- LINENO=\"1\"\n",
    "stderr": "1) a\n#? "
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`LINENO binding ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let execution: DurableExecution;
  const commands = new CommandRegistry([createPrintfCommand(), {
    name: 'signal', execute: () => { execution.deliverSignal('USR1'); return { exitCode: 0 }; },
  }]);
  execution = new DurableExecution(fixture.source, { fs, commands });
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
