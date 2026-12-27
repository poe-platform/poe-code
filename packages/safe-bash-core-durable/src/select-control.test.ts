import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 EOF, negation, errexit and loop-transfer results.
const cases = [
  {"source": "select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1::unset\n"},
  {"source": "select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "status=0:0:blue\n"},
  {"source": "select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1::unset\n"},
  {"source": "select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? #? ", "output": "\nstatus=1:1:blue\n"},
  {"source": "select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1::unset\n"},
  {"source": "select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? #? ", "output": "\nstatus=1:0:blue\n"},
  {"source": "select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1::unset\n"},
  {"source": "select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? return: can only `return' from a function or sourced script\n#? ", "output": "\nstatus=1:2:blue\n"},
  {"source": "! select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0::unset\n"},
  {"source": "! select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "status=1:0:blue\n"},
  {"source": "! select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0::unset\n"},
  {"source": "! select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? #? ", "output": "\nstatus=0:1:blue\n"},
  {"source": "! select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0::unset\n"},
  {"source": "! select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? #? ", "output": "\nstatus=0:0:blue\n"},
  {"source": "! select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0::unset\n"},
  {"source": "! select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? return: can only `return' from a function or sourced script\n#? ", "output": "\nstatus=0:2:blue\n"},
  {"source": "set -e; select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1:0:unset\n"},
  {"source": "set -e; select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "status=0:0:blue\n"},
  {"source": "set -e; select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1:0:unset\n"},
  {"source": "set -e; select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 1, "stderr": "1) red\n2) blue\n#? ", "output": ""},
  {"source": "set -e; select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1:0:unset\n"},
  {"source": "set -e; select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? #? ", "output": "\nstatus=1:0:blue\n"},
  {"source": "set -e; select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=1:0:unset\n"},
  {"source": "set -e; select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 2, "stderr": "1) red\n2) blue\n#? return: can only `return' from a function or sourced script\n", "output": ""},
  {"source": "set -e; ! select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0:0:unset\n"},
  {"source": "set -e; ! select x in red blue; do break; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "status=1:0:blue\n"},
  {"source": "set -e; ! select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0:0:unset\n"},
  {"source": "set -e; ! select x in red blue; do false; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? #? ", "output": "\nstatus=0:1:blue\n"},
  {"source": "set -e; ! select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0:0:unset\n"},
  {"source": "set -e; ! select x in red blue; do continue; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? #? ", "output": "\nstatus=0:0:blue\n"},
  {"source": "set -e; ! select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "", "status": 0, "stderr": "1) red\n2) blue\n#? ", "output": "\nstatus=0:0:unset\n"},
  {"source": "set -e; ! select x in red blue; do return 7; done; printf \"status=%s:%s:%s\\n\" \"$?\" \"${PIPESTATUS[*]}\" \"${x-unset}\"", "stdin": "2\n", "status": 0, "stderr": "1) red\n2) blue\n#? return: can only `return' from a function or sourced script\n#? ", "output": "\nstatus=0:2:blue\n"}
];
for (const entry of cases) test('select control transfers preserve Bash status across restore: ' + entry.source + ' / ' + JSON.stringify(entry.stdin), async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([
    createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) },
  ]);
  let execution = new DurableExecution(entry.source, { fs, commands, stdin: entry.stdin });
  try {
    for (let count = 0; count < 800 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, entry.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), entry.output);
    assert.equal(new TextDecoder().decode(execution.result.stderr), entry.stderr);
  } finally { await fs.destroy(); }
});
