import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded GNU Bash 5.2 descriptor errors. Named descriptor words can expose
// an unstable address-derived label in Bash; here they use the resolved target.
const cases = [
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( false <&99 ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( ( false <&99 ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; false <&99 ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false <&99 ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false <&99 ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false <&99 ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&99; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : 99<&99; printf ':status=%s' \"$?\"",
    "stdout": ":status=0",
    "stderr": "",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : 0<&0; printf ':status=%s' \"$?\"",
    "stdout": ":status=0",
    "stderr": "",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : 1>&1; printf ':status=%s' \"$?\"",
    "stdout": ":status=0",
    "stderr": "",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : 3>&99; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&\"$fd\"; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "\"$fd\": Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : 3>&\"$fd\"; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "3: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&\"\"; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "\"\": Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&-1; printf ':status=%s' \"$?\"",
    "stdout": ":status=0",
    "stderr": "",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&999999999999999999999999999; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "999999999999999999999999999: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : {allocated}<&99; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "redirection error: cannot duplicate fd: Bad file descriptor\n99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&$(printf 99); printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "$(printf 99): Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&0-; printf ':status=%s' \"$?\"",
    "stdout": ":status=0",
    "stderr": "",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : 99<&99-; printf ':status=%s' \"$?\"",
    "stdout": ":status=0",
    "stderr": "",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; : {allocated}<&\"$fd\"; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "redirection error: cannot duplicate fd: Bad file descriptor\n99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": ": 3<&\"99\"; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "3: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": ": 3<&99-; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "99: Bad file descriptor\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": ": <&9'9'; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "9'9': Bad file descriptor\n",
    "status": 0,
    "calls": 0
  }
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`descriptor diagnostics preserve the original target ${index}, restore=${restore}`, async () => {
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

for (const restore of [false, true]) test(`formatting a bad descriptor does not rerun its command substitution, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'descriptor', async execute(context) {
    calls++; await context.stdout.write(new TextEncoder().encode('99')); return { exitCode: 0 };
  } }]);
  const source = ': <&"$(descriptor)"'; let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '"$(descriptor)": Bad file descriptor\n');
  } finally { await fs.destroy(); }
});
