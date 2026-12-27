import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash 5.2 selection of ERR eligibility before command execution.
const cases = [
  {
    "source": "f(){ trap 'printf I' ERR; false; }; f; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "I:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  },
  {
    "source": "trap 'printf O' ERR; f(){ trap 'printf I' ERR; false; }; f; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "II:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  },
  {
    "source": "trap '' ERR; f(){ trap 'printf I' ERR; false; }; f; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "I:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  },
  {
    "source": "set -E; f(){ trap 'printf I' ERR; false; }; f; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "I:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  },
  {
    "source": "set -E; trap 'printf O' ERR; f(){ trap 'printf I' ERR; false; }; f; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "II:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  },
  {
    "source": "trap 'trap \"printf F\" ERR' DEBUG; false; trap - DEBUG; printf end",
    "status": 0,
    "stdout": "end",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "trap 'trap \"printf F\" ERR' DEBUG; f(){ false; }; f; trap - DEBUG; printf end",
    "status": 0,
    "stdout": "end",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "trap 'trap \"printf F\" ERR' DEBUG; ((0)); trap - DEBUG; printf end",
    "status": 0,
    "stdout": "end",
    "stderr": "",
    "calls": 0
  },
  {
    "source": "trap 'trap \"printf F\" ERR' DEBUG; [[ a = b ]]; trap - DEBUG; printf end",
    "status": 0,
    "stdout": "end",
    "stderr": "",
    "calls": 0
  },
  {
    "source": "trap 'trap \"printf F\" ERR' DEBUG; :; false; trap - DEBUG; printf end",
    "status": 0,
    "stdout": "Fend",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "trap 'printf O' ERR; trap 'trap \"printf F\" ERR' DEBUG; false; trap - DEBUG; printf end",
    "status": 0,
    "stdout": "Fend",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "trap 'printf O' ERR; trap 'trap - ERR' DEBUG; false; trap - DEBUG; printf end",
    "status": 0,
    "stdout": "end",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "f(){ trap 'printf I' ERR; return 4; }; f; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": ":a=4;I:b=1",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "f(){ trap 'printf I' ERR; false; }; g(){ f; }; g; printf done",
    "status": 0,
    "stdout": "Idone",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "set -E; f(){ trap 'printf I' ERR; false; }; g(){ f; }; g; printf done",
    "status": 0,
    "stdout": "Idone",
    "stderr": "",
    "calls": 1
  },
  {
    "source": "shopt -s lastpipe; f(){ trap 'printf I' ERR; false; }; : | f; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "I:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  },
  {
    "source": "eval 'trap \"printf I\" ERR; false'; printf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "I:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  },
  {
    "source": "source /dev/stdin <<'EOF'\ntrap 'printf I' ERR\nfalse\nEOF\nprintf ':a=%s;' \"$?\"; false; printf ':b=%s' \"$?\"",
    "status": 0,
    "stdout": "I:a=1;I:b=1",
    "stderr": "",
    "calls": 2
  }
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`ERR eligibility is selected before execution ${index}, restore=${restore}`, async () => {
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

test('ERR selection survives a pause before DEBUG and rejects malformed receipts', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => { calls++; return { exitCode: 1 }; } }]);
  const source = 'trap \'trap "printf F" ERR\' DEBUG; false; trap - DEBUG; printf end';
  let execution = new DurableExecution(source, { fs, commands }), reached = false;
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' && event.signal === 'DEBUG') { reached = true; break; }
    }
    assert.ok(reached); const checkpoint = execution.snapshot();
    for (const selection of [undefined, null, 0, 'false']) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame: Extract<Snapshot['frames'][number], { kind: 'and-or' }> = state.frames.findLast(frame => frame.kind === 'and-or')!;
      assert.equal(frame.errorTrapped, false); Object.assign(frame, { errorTrapped: selection });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await execution.run()).exitCode, 0); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'end');
  } finally { await fs.destroy(); }
});
