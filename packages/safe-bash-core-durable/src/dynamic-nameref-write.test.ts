import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash behavior with clock samples replaced by the controlled host clock.
const cases = [
  {
    "source": "SECONDS=0; declare -n SECONDS=target; SECONDS=value; printf \"after:%s\" \"$?\"",
    "stdout": "",
    "stderr": "`0': not a valid identifier\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; SECONDS+=value; printf \"after:%s\" \"$?\"",
    "stdout": "",
    "stderr": "`0': not a valid identifier\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; read SECONDS <<<value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "read: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf -v SECONDS %s value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "printf: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; export SECONDS=value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "export: `0': not a valid identifier\nexport: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; declare SECONDS=value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "declare: `0=value': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; readonly SECONDS=value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "readonly: `0': not a valid identifier\nreadonly: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; unset SECONDS; printf \"after:%s\" \"$?\"",
    "stdout": "after:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; for SECONDS in value; do :; done; printf \"after:%s\" \"$?\"",
    "stdout": "after:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; mapfile -t SECONDS <<<value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "mapfile: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; getopts a SECONDS -a; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "getopts: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; SECONDS=value :; printf \"after:%s\" \"$?\"",
    "stdout": "after:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; SECONDS=value printf done; printf \"after:%s\" \"$?\"",
    "stdout": "doneafter:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; read first SECONDS last <<<\"one two three\"; printf \"%s|%s\" \"$first\" \"${last-unset}\"; printf \"after:%s\" \"$?\"",
    "stdout": "one|unsetafter:0",
    "stderr": "read: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; read -a SECONDS <<<value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "read: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"abc%nTAIL\" SECONDS; printf \"after:%s\" \"$?\"",
    "stdout": "abcTAILafter:0",
    "stderr": "printf: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf -v \"SECONDS[0]\" %s value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "printf: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; export SECONDS; printf \"%s\" \"${SECONDS@a}\"; printf \"after:%s\" \"$?\"",
    "stdout": "",
    "stderr": "export: `0': not a valid identifier\n0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; export -n SECONDS; printf \"after:%s\" \"$?\"",
    "stdout": "after:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; declare SECONDS; printf \"after:%s\" \"$?\"",
    "stdout": "after:0",
    "stderr": "declare: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; declare -p SECONDS; printf \"after:%s\" \"$?\"",
    "stdout": "declare -in SECONDS=\"0\"\nafter:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; declare SECONDS+=value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "declare: `0+=value': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; declare -g SECONDS=value; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "declare: `0=value': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; readonly SECONDS; printf \"after:%s\" \"$?\"",
    "stdout": "after:0",
    "stderr": "readonly: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; export first=one SECONDS=value last=three; printf \"%s|%s\" \"$first\" \"$last\"; printf \"after:%s\" \"$?\"",
    "stdout": "one|threeafter:0",
    "stderr": "export: `0': not a valid identifier\nexport: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; declare first=one SECONDS=value last=three; printf \"%s|%s\" \"$first\" \"$last\"; printf \"after:%s\" \"$?\"",
    "stdout": "one|threeafter:0",
    "stderr": "declare: `0=value': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; readonly first=one SECONDS=value last=three; printf \"%s|%s\" \"$first\" \"$last\"; printf \"after:%s\" \"$?\"",
    "stdout": "one|threeafter:0",
    "stderr": "readonly: `0': not a valid identifier\nreadonly: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; for SECONDS in 2+3; do printf body; done; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`2+3': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; for SECONDS in \"bad value\"; do printf body; done; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`bad value': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; for SECONDS in target; do printf body; done; printf \"after:%s\" \"$?\"",
    "stdout": "bodyafter:0",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; SECONDS[0]=value; printf \"after:%s\" \"$?\"",
    "stdout": "",
    "stderr": "`0': not a valid identifier\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; SECONDS=(one two); printf \"after:%s\" \"$?\"",
    "stdout": "",
    "stderr": "`0': not a valid identifier\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; declare -a SECONDS=(one two); printf \"after:%s\" \"$?\"",
    "stdout": "",
    "stderr": "`0': not a valid identifier\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; select SECONDS in one; do printf body; break; done <<<1; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "1) one\n#? `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (SECONDS=value); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(SECONDS=value); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { SECONDS=value; } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "`0': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (read SECONDS <<<value); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "read: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(read SECONDS <<<value); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "read: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { read SECONDS <<<value; } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "read: `0': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (printf -v SECONDS %s value); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "printf: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(printf -v SECONDS %s value); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "printf: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { printf -v SECONDS %s value; } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "printf: `0': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (export SECONDS=value); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "export: `0': not a valid identifier\nexport: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(export SECONDS=value); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "export: `0': not a valid identifier\nexport: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { export SECONDS=value; } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "export: `0': not a valid identifier\nexport: `0': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (declare SECONDS=value); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "declare: `0=value': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(declare SECONDS=value); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "declare: `0=value': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { declare SECONDS=value; } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "declare: `0=value': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (readonly SECONDS=value); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "readonly: `0': not a valid identifier\nreadonly: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(readonly SECONDS=value); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "readonly: `0': not a valid identifier\nreadonly: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { readonly SECONDS=value; } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "readonly: `0': not a valid identifier\nreadonly: `0': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (declare -a SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:4",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(declare -a SECONDS=(one two)); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { declare -a SECONDS=(one two); } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "`0': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (getopts a SECONDS -a); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "getopts: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(getopts a SECONDS -a); printf \"after:%s:%s\" \"$?\" \"$value\"",
    "stdout": "after:1:",
    "stderr": "getopts: `0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { getopts a SECONDS -a; } 2>&1 | while IFS= read -r line; do printf \"%s\\n\" \"$line\"; done; printf after",
    "stdout": "getopts: `0': not a valid identifier\nafter",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -o pipefail; SECONDS=(one two) | :; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { SECONDS=(one two); } & wait $!; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (declare -a SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:4",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(declare -a SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -o pipefail; declare -a SECONDS=(one two) | :; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { declare -a SECONDS=(one two); } & wait $!; printf \"after:%s\" \"$?\"",
    "stdout": "after:4",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (declare SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(declare SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -o pipefail; declare SECONDS=(one two) | :; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { declare SECONDS=(one two); } & wait $!; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (readonly SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:4",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(readonly SECONDS=(one two)); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -o pipefail; readonly SECONDS=(one two) | :; printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { readonly SECONDS=(one two); } & wait $!; printf \"after:%s\" \"$?\"",
    "stdout": "after:4",
    "stderr": "`0': not a valid identifier\n",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`dynamic nameref write ${index}, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  context.mock.getter(performance, 'timeOrigin', () => 1790000000000);
  context.mock.method(performance, 'now', () => 123.456);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout, fixture.source);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr, fixture.source);
    assert.equal(execution.result.exitCode, fixture.status, fixture.source);
  } finally { await fs.destroy(); }
});

test('rejected nameref array declarations retain their scope and declared type', async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  const source = 'SECONDS=0; declare -n SECONDS=target; (declare -a SECONDS=(one two))';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-array-error') break;
    const snapshot = execution.snapshot(), original = JSON.parse(snapshot).frames.at(-1);
    assert.equal(original.kind, 'array-assignment');
    assert.equal(original.phase, 'nameref-error');
    assert.equal(original.scope, 'visible');
    assert.equal(original.arrayKind, 'indexed');
    for (const [field, value] of [['scope', 'global'], ['arrayKind', null], ['arrayKind', 'associative'], ['phase', 'retype']]) {
      const state = JSON.parse(snapshot);
      state.frames.at(-1)[field as string] = value;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    await restored.run();
    assert.equal(restored.result.exitCode, 4);
  } finally { await fs.destroy(); }
});
