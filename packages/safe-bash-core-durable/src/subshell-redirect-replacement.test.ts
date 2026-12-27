import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded GNU Bash 5.2 redirection and launch failures in sole subshell commands.
const cases = [
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (false <&0); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (false) <&0; printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (missing_command_927 <&0); printf ':status=%s' \"$?\"",
    "stdout": "F:status=127",
    "stderr": "missing_command_927: command not found\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (false </missing-927); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "/missing-927: No such file or directory\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (false) </missing-927; printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "/missing-927: No such file or directory\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (false <&0); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (false) <&0; printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (missing_command_927 <&0); printf ':status=%s' \"$?\"",
    "stdout": "F:status=127X",
    "stderr": "missing_command_927: command not found\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (false </missing-927); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "/missing-927: No such file or directory\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (false) </missing-927; printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "/missing-927: No such file or directory\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false <<<ok ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false <<<ok ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false <<<ok ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false <<<\"${missing:?required}\" ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "missing: required\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false <<<\"${missing:?required}\" ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "missing: required\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false <<<\"${missing:?required}\" ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "missing: required\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false <<<$((1/0)) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false <<<$((1/0)) ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false <<<$((1/0)) ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false {fd}<&0 ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false {fd}<&0 ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false {fd}<&0 ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false <&0 0<&- ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false <&0 0<&- ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false <&0 0<&- ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false <&$(printf 0) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false <&$(printf 0) ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false <&$(printf 0) ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false < <(printf ignored) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false < <(printf ignored) ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false < <(printf ignored) ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false <<<ok ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false <<<ok ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false <<<ok ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false <<<\"${missing:?required}\" ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "missing: required\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false <<<\"${missing:?required}\" ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "missing: required\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false <<<\"${missing:?required}\" ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "missing: required\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false <<<$((1/0)) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false <<<$((1/0)) ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false <<<$((1/0)) ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "1/0: division by 0 (error token is \"0\")\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false {fd}<&0 ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false {fd}<&0 ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false {fd}<&0 ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false <&0 0<&- ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false <&0 0<&- ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false <&0 0<&- ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false < <(printf ignored) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false < <(printf ignored) ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false < <(printf ignored) ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  }
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`sole redirected commands replace their inherited handlers ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => { calls++; return { exitCode: 1 }; } }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(calls, fixture.calls); assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
