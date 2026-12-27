import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 results; native reference commands are not run in tests.
const cases = [
  {
    "source": "printf \"<%s>\" \"${PIPESTATUS[@]}\"",
    "output": "<>",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false; printf \"<%s>\" \"${PIPESTATUS[@]}\"",
    "output": "<1>",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "(exit 7) | (exit 3); printf \"<%s>\" \"${PIPESTATUS[@]}\"",
    "output": "<7><3>",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "set -o pipefail; (exit 7) | true; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "7:7:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "! (exit 7); printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:7:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "! { (exit 7) | true; }; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:7:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "! false | true; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; saved=(\"${PIPESTATUS[@]}\"); printf \"%s:\" \"${saved[@]}\" \"${PIPESTATUS[@]}\"",
    "output": "1:0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; if false; then :; fi; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; if true; then (exit 9); fi; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "9:9:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; for x in a b; do (exit 4); done; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "4:4:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; f(){ (exit 7) | true; }; f; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; f(){ (exit 7) | true; }; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; { false; }; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; value=$(false | true); printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; value=$(printf \"%s:\" \"${PIPESTATUS[@]}\"); printf \"%s/%s:\" \"$value\" \"${PIPESTATUS[*]}\"",
    "output": "1:0:/0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; false & printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"; wait; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:0:0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; [[ x == y ]]; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ((0)); printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; eval \"false | true\"; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; trap 'printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"' EXIT",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; unset PIPESTATUS; false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "PIPESTATUS=hello; declare -p PIPESTATUS",
    "output": "declare -- PIPESTATUS=\"hello\"\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "readonly PIPESTATUS; false | true; declare -p PIPESTATUS",
    "output": "declare -r PIPESTATUS\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "f(){ local PIPESTATUS; false | true; declare -p PIPESTATUS; }; f; declare -p PIPESTATUS",
    "output": "declare -- PIPESTATUS\ndeclare -a PIPESTATUS=([0]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "f(){ return 7; }; ! f; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:7:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; while false; do :; done; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; case x in y) :;; esac; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; set -e; (exit 7) | true; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:7:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -a PIPESTATUS=(9); false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "PIPESTATUS=(9); false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -a PIPESTATUS=(); false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "PIPESTATUS=(); false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -a PIPESTATUS; PIPESTATUS[0]=9; false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; f(){ local -a PIPESTATUS=(9); false | false; declare -p PIPESTATUS; }; f",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"1\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; PIPESTATUS=hello; false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; unset \"PIPESTATUS[@]\"; false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; declare -n PIPESTATUS=target; false | true; declare -p PIPESTATUS target",
    "output": "declare -a PIPESTATUS=([0]=\"1\" [1]=\"0\")\n",
    "status": 1,
    "stderr": "/usr/bin/bash: line 1: declare: PIPESTATUS: reference variable cannot be an array\n/usr/bin/bash: line 1: declare: target: not found\n"
  },
  {
    "source": "false | true; readonly PIPESTATUS; false | false; declare -p PIPESTATUS",
    "output": "declare -ar PIPESTATUS=([0]=\"1\" [1]=\"1\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "declare -a PIPESTATUS; false | true; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; f(){ local PIPESTATUS; false | false; declare -p PIPESTATUS; }; f; declare -p PIPESTATUS",
    "output": "declare -- PIPESTATUS\ndeclare -a PIPESTATUS=([0]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "f(){ local -a PIPESTATUS; false | true; declare -p PIPESTATUS; }; f; declare -p PIPESTATUS",
    "output": "declare -a PIPESTATUS\ndeclare -a PIPESTATUS=([0]=\"0\")\n",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! export \"bad name\"; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:",
    "status": 0,
    "stderr": "/usr/bin/bash: line 1: export: `bad name': not a valid identifier\n"
  },
  {
    "source": "false | true; ! printf \"%s\" abc; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "abc1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; set -m; (exit 7) | true; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:7:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; set -m; ! (exit 7); printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:7:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! readonly -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! command -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! exec -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! type -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! set -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! export -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! local x 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! umask -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! dirs -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! read -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! mapfile -Z 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! getopts 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:2:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! let \"1/0\" 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! type true >&- 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; ! command -V true >&- 2>/dev/null; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "trap 'printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"' EXIT; false | true; exit 7",
    "output": "7:1:0:",
    "status": 7,
    "stderr": ""
  },
  {
    "source": "trap 'printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"' EXIT; (exit 7) | (exit 3); exit 9",
    "output": "9:7:3:",
    "status": 9,
    "stderr": ""
  },
  {
    "source": "set -e -o pipefail; trap 'printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"' EXIT; (exit 7) | (exit 3)",
    "output": "3:7:3:",
    "status": 3,
    "stderr": ""
  },
  {
    "source": "f(){ return 7; }; trap 'printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"' EXIT; f",
    "output": "7:7:",
    "status": 7,
    "stderr": ""
  },
  {
    "source": "false | true; for x in 1; do break; done; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; for x in 1; do continue; done; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; trap 'printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"' EXIT; :",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "trap 'printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"' EXIT; false | true; exit bad 2>/dev/null",
    "output": "2:1:0:",
    "status": 2,
    "stderr": ""
  },
  {
    "source": "false | true; for ((i=0;i<1;i++)); do false; done; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "1:1:",
    "status": 0,
    "stderr": ""
  },
  {
    "source": "false | true; [[ -n x ]] && :; printf \"%s:\" \"$?\" \"${PIPESTATUS[@]}\"",
    "output": "0:0:",
    "status": 0,
    "stderr": ""
  }
];
for (const entry of cases) test('pipeline statuses survive every checkpoint: ' + entry.source, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([
    createPrintfCommand(), { name: 'true', execute: () => ({ exitCode: 0 }) }, { name: 'false', execute: () => ({ exitCode: 1 }) },
  ]);
  let execution = new DurableExecution(entry.source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    const diagnostic = new TextDecoder().decode(execution.result.stderr);
    const expected = entry.stderr.split('\n').filter(Boolean).map(line => line.slice(line.indexOf(': ', line.indexOf(': ') + 2) + 2));
    if (expected.length) for (const message of expected) assert.ok(diagnostic.includes(message), diagnostic);
    else assert.equal(diagnostic, '');
  } finally { await fs.destroy(); }
});
