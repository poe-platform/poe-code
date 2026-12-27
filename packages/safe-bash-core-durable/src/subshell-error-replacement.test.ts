import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded GNU Bash 5.2 output with the false builtin disabled.
const cases = [
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (false); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (:; false); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (false; :); printf ':status=%s' \"$?\"",
    "stdout": "F:status=0",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( (false) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( (false); : ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=0",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; ( :; (false) ); printf ':status=%s' \"$?\"",
    "stdout": "FF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (missing_command_927); printf ':status=%s' \"$?\"",
    "stdout": "F:status=127",
    "stderr": "missing_command_927: command not found\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (false $(trap 'printf S' ERR; false)); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 2
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (f(){ false; }; f); printf ':status=%s' \"$?\"",
    "stdout": "FFF:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; (command false); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (false); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (:; false); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (false; :); printf ':status=%s' \"$?\"",
    "stdout": "FX:status=0X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( (false) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( (false); : ); printf ':status=%s' \"$?\"",
    "stdout": "FX:status=0X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; (false) ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (missing_command_927); printf ':status=%s' \"$?\"",
    "stdout": "F:status=127X",
    "stderr": "missing_command_927: command not found\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (false $(trap 'printf S' ERR; false)); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 2
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (f(){ false; }; f); printf ':status=%s' \"$?\"",
    "stdout": "FFXF:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; (command false); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "",
    "status": 0,
    "calls": 1
  }
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`sole subshell commands replace their inherited handlers ${index}, restore=${restore}`, async () => {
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

for (const source of ['enable -n false; (false)', 'enable -n false; ( (false) )'])
  test(`sole subshell replacement rejects a target outside its owning scope: ${source}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([{ name: 'false', execute: () => { calls++; return { exitCode: 1 }; } }]);
    let execution = new DurableExecution(source, { fs, commands }), reached = false;
    try {
      for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-invocation') { reached = true; break; }
      assert.ok(reached); const checkpoint = execution.snapshot();
      for (const target of [-1, 0, 100, '2', true]) {
        const state = JSON.parse(checkpoint);
        state.frames.at(-1).replacementScope = target;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
      }
      execution = DurableExecution.restore(source, checkpoint, { fs, commands });
      assert.equal((await execution.run()).exitCode, 1); assert.equal(calls, 1);
    } finally { await fs.destroy(); }
  });

for (const signal of ['TERM', 'KILL'] as const) test(`a sole nested subshell can be interrupted while replacement unwinds: ${signal}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, sent = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => { calls++; return { exitCode: 1 }; } }]);
  const source = `enable -n false; trap 'printf F' ERR; set -E; ( (false) ); printf 'after:%s' "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot());
      if (!sent && event.kind === 'before-unwind' && state.frames.at(-2)?.kind === 'and-or' && state.frames.filter((frame: { kind: string }) => frame.kind === 'subshell').length === 1) {
        sent = true; execution.deliverSignal(signal, '0');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.ok(sent); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), signal === 'TERM' ? 'Fafter:143' : 'Fafter:137');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
