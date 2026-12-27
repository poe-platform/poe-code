import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { DurableExecution, CommandRegistry } from './index.js';

// Recorded Bash behavior with clock samples replaced by the controlled host clock.
const cases = [
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"$SECONDS\"; printf after",
    "stdout": "",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${SECONDS}\"; printf after",
    "stdout": "",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${SECONDS@a}\"; printf after",
    "stdout": "",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${#SECONDS}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${SECONDS[0]}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${SECONDS[@]}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${SECONDS:-fallback}\"; printf after",
    "stdout": "",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${SECONDS:0:3}\"; printf after",
    "stdout": "",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${SECONDS@Q}\"; printf after",
    "stdout": "",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"$EPOCHSECONDS\"; printf after",
    "stdout": "",
    "stderr": "1790000000: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${EPOCHSECONDS}\"; printf after",
    "stdout": "",
    "stderr": "1790000000: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${EPOCHSECONDS@a}\"; printf after",
    "stdout": "",
    "stderr": "1790000000: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${!EPOCHSECONDS}\"; printf after",
    "stdout": "<1790000000>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${#EPOCHSECONDS}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${EPOCHSECONDS[0]}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${EPOCHSECONDS[@]}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${EPOCHSECONDS:-fallback}\"; printf after",
    "stdout": "",
    "stderr": "1790000000: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${EPOCHSECONDS:0:3}\"; printf after",
    "stdout": "",
    "stderr": "1790000000: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; printf \"<%s>\" \"${EPOCHSECONDS@Q}\"; printf after",
    "stdout": "",
    "stderr": "1790000000: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"$EPOCHREALTIME\"; printf after",
    "stdout": "",
    "stderr": "1790000000.123456: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${EPOCHREALTIME}\"; printf after",
    "stdout": "",
    "stderr": "1790000000.123456: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${EPOCHREALTIME@a}\"; printf after",
    "stdout": "",
    "stderr": "1790000000.123456: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${!EPOCHREALTIME}\"; printf after",
    "stdout": "<1790000000.123456>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${#EPOCHREALTIME}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${EPOCHREALTIME[0]}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${EPOCHREALTIME[@]}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${EPOCHREALTIME:-fallback}\"; printf after",
    "stdout": "",
    "stderr": "1790000000.123456: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${EPOCHREALTIME:0:3}\"; printf after",
    "stdout": "",
    "stderr": "1790000000.123456: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; printf \"<%s>\" \"${EPOCHREALTIME@Q}\"; printf after",
    "stdout": "",
    "stderr": "1790000000.123456: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -u; printf \"<%s>\" \"${!SECONDS@Q}\"; printf after",
    "stdout": "<'0'>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -u; printf \"<%s>\" \"${!SECONDS@a}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -u; printf \"<%s>\" \"${!SECONDS:-fallback}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -u; printf \"<%s>\" \"${#SECONDS}\"; printf after",
    "stdout": "",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; set -u; printf \"<%s>\" \"${SECONDS[0]}\"; printf after",
    "stdout": "",
    "stderr": "SECONDS[0]: unbound variable\n",
    "status": 127
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; set -u; printf \"<%s>\" \"${!EPOCHSECONDS@Q}\"; printf after",
    "stdout": "<'1790000000'>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; set -u; printf \"<%s>\" \"${!EPOCHSECONDS@a}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; set -u; printf \"<%s>\" \"${!EPOCHSECONDS:-fallback}\"; printf after",
    "stdout": "<1790000000>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; set -u; printf \"<%s>\" \"${#EPOCHSECONDS}\"; printf after",
    "stdout": "",
    "stderr": "1790000000: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHSECONDS=target; set -u; printf \"<%s>\" \"${EPOCHSECONDS[0]}\"; printf after",
    "stdout": "",
    "stderr": "EPOCHSECONDS[0]: unbound variable\n",
    "status": 127
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; set -u; printf \"<%s>\" \"${!EPOCHREALTIME@Q}\"; printf after",
    "stdout": "<'1790000000.123456'>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; set -u; printf \"<%s>\" \"${!EPOCHREALTIME@a}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; set -u; printf \"<%s>\" \"${!EPOCHREALTIME:-fallback}\"; printf after",
    "stdout": "<1790000000.123456>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; set -u; printf \"<%s>\" \"${#EPOCHREALTIME}\"; printf after",
    "stdout": "",
    "stderr": "1790000000.123456: invalid variable name for name reference\n",
    "status": 1
  },
  {
    "source": "SECONDS=0; declare -n EPOCHREALTIME=target; set -u; printf \"<%s>\" \"${EPOCHREALTIME[0]}\"; printf after",
    "stdout": "",
    "stderr": "EPOCHREALTIME[0]: unbound variable\n",
    "status": 127
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS@A}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS@E}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS@K}\"; printf after",
    "stdout": "<'0'>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS@k}\"; printf after",
    "stdout": "<'0'>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS@U}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS@L}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS#0}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS%0}\"; printf after",
    "stdout": "<>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS:0:1}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS/0/replaced}\"; printf after",
    "stdout": "<replaced>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS^^}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS+yes}\"; printf after",
    "stdout": "<yes>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS=changed}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${!SECONDS?bad}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"<%s>\" \"${#SECONDS}\"; printf after",
    "stdout": "<0>after",
    "stderr": "",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; (printf \"%s\" \"$SECONDS\"); printf after",
    "stdout": "after",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; value=$(printf \"%s\" \"$SECONDS\"); printf \"after:%s\" \"$?\"",
    "stdout": "after:1",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; printf \"%s\" \"$SECONDS\" | :; printf after",
    "stdout": "after",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; { printf \"%s\" \"$SECONDS\"; } & wait; printf after",
    "stdout": "after",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 0
  },
  {
    "source": "SECONDS=0; declare -n SECONDS=target; trap \"printf exit\" EXIT; printf \"%s\" \"$SECONDS\"",
    "stdout": "exit",
    "stderr": "0: invalid variable name for name reference\n",
    "status": 1
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`dynamic nameref ${index}, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  context.mock.getter(performance, 'timeOrigin', () => 1790000000000);
  context.mock.method(performance, 'now', () => 123.456);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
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

for (const restore of [false, true]) test(`invalid nameref selection survives handler rebinding, restore=${restore}`, async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'trap "declare +n SECONDS; SECONDS=55" USR1; SECONDS=0; declare -n SECONDS=target; printf %s "$SECONDS"; printf after';
  let interrupted = false;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event?.kind === 'parameter-reference' && event.name === 'SECONDS') {
        assert.equal(event.target, '0'); interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted);
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '0: invalid variable name for name reference\n');
    assert.equal(execution.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('invalid nameref snapshots validate the retained failure selection', async context => {
  context.mock.method(Date, 'now', () => 1790000000123);
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = 'SECONDS=0; declare -n SECONDS=target; printf %s "$SECONDS"';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event?.kind !== 'parameter-reference' || event.name !== 'SECONDS') continue;
      const snapshot = execution.snapshot();
      for (const mutation of ['false', 'missing', 'identifier', 'array', 'absent-target']) {
        const saved = JSON.parse(snapshot), frame = saved.frames.at(-1);
        assert.equal(frame.namerefInvalid, true);
        if (mutation === 'false') frame.namerefInvalid = false;
        if (mutation === 'missing') delete frame.namerefInvalid;
        if (mutation === 'identifier') frame.nameref = 'target';
        if (mutation === 'array') frame.nameref = 'target[0]';
        if (mutation === 'absent-target') delete frame.nameref;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /Invalid durable shell snapshot/);
      }
      return;
    }
    assert.fail('missing nameref selection boundary');
  } finally { await fs.destroy(); }
});
