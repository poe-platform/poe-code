import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded GNU Bash 5.2 diagnostic expansion; native tools are not run by these tests.
const cases = [
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( false <&$(printf 0) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "$(printf 0): ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( ( false <&$(printf 0) ) ); printf ':status=%s' \"$?\"",
    "stdout": "F:status=1X",
    "stderr": "$(printf 0): ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "enable -n false; trap 'printf F' ERR; set -E; set -T; trap 'trap \"printf X\" EXIT' DEBUG; ( :; false <&$(printf 0) ); printf ':status=%s' \"$?\"",
    "stdout": "FXF:status=1X",
    "stderr": "$(printf 0): ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&abc; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "abc: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&\"$invalid\"; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "abc: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&$(printf abc); printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "$(printf abc): ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&$(printf \"0 1\"); printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "$(printf \"0 1\"): ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "fd=99; invalid=abc; move=99-; : <&\"$move\"; printf ':status=%s' \"$?\"",
    "stdout": ":status=1",
    "stderr": "99-: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; : <&x$((i++)); printf \":%s:%s\" \"$?\" \"$i\"",
    "stdout": ":1:2",
    "stderr": "x1: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; : <&\"$(printf effect >&2; printf a)$((i++))\"; printf \":%s:%s\" \"$?\" \"$i\"",
    "stdout": ":1:2",
    "stderr": "effect$(printf effect 1>&2; printf a)1: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "x=\"a b\"; : <&$x; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "$x: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "x=\"a b\"; : <&\"$x\"; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "a b: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "unset x; : <&$x; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "$x: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; : <&x${v:=$((i++))}; printf \":%s:%s:%s\" \"$?\" \"$i\" \"$v\"",
    "stdout": ":1:1:0",
    "stderr": "x0: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; arr=(a b); : <&\"${arr[i++]}x\"; printf \":%s:%s\" \"$?\" \"$i\"",
    "stdout": ":1:2",
    "stderr": "bx: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; : <&x$((i += $(printf effect >&2; printf 1))); printf \":%s:%s\" \"$?\" \"$i\"",
    "stdout": ":1:2",
    "stderr": "effecteffectx2: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "x=abc; : <&\"${x:-$(printf BAD >&2)}\"; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "abc: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "unset x; : <&\"${x:-$(printf effect >&2; printf abc)}\"; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "effecteffectabc: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": ": <&`printf effect >&2; printf abc`; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "effect`printf effect >&2; printf abc`: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": ": <&\"`printf effect >&2; printf abc`\"; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "effect`printf effect >&2; printf abc`: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; : <&{a,b}$((i++)); printf \":%s:%s\" \"$?\" \"$i\"",
    "stdout": ":1:4",
    "stderr": "{a,b}$((i++)): ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; : {fd}<&x$((i++)); printf \":%s:%s\" \"$?\" \"$i\"",
    "stdout": ":1:1",
    "stderr": "fd: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "i=0; : {fd}<&{a,b}$((i++)); printf \":%s:%s\" \"$?\" \"$i\"",
    "stdout": ":1:2",
    "stderr": "fd: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  },
  {
    "source": "unset x; : {fd}<&\"${x:-$(printf effect >&2; printf abc)}\"; printf \":%s\" \"$?\"",
    "stdout": ":1",
    "stderr": "effectfd: ambiguous redirect\n",
    "status": 0,
    "calls": 0
  }
];

for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`ambiguous redirection retains its diagnostic expansion ${index}, restore=${restore}`, async () => {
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

for (const [operand, count, label] of [
  ['x$(descriptor)$((i++))', 1, 'x$(descriptor)1'],
  ['x${missing:-$(descriptor)}$((i++))', 2, 'xabc1'],
  ['x$((i += $(descriptor number)))', 2, 'x2'],
] as const) for (const restore of [false, true]) test(`diagnostic expansion retains command substitution selection: ${operand}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'descriptor', async execute(context) {
    calls++; await context.stdout.write(new TextEncoder().encode(context.args[0] === 'number' ? '1' : 'abc')); return { exitCode: 0 };
  } }]);
  const source = `i=0; : <&"${operand}"; printf ':status=%s:i=%s' "$?" "$i"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let steps = 0; steps < 1000 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, count); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), ':status=1:i=2');
    assert.equal(new TextDecoder().decode(execution.result.stderr), label + ': ambiguous redirect\n');
  } finally { await fs.destroy(); }
});

test('the diagnostic boundary retains completed expansion and rejects malformed error frames', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'descriptor', async execute(context) {
    calls++; await context.stdout.write(new TextEncoder().encode('abc')); return { exitCode: 0 };
  } }]);
  const source = 'i=0; : <&"x$(descriptor)$((i++))"; printf %s "$i"';
  let execution = new DurableExecution(source, { fs, commands }), reached = false;
  try {
    for (let steps = 0; steps < 500; steps++) if ((await execution.step()).kind === 'before-redirection-error') { reached = true; break; }
    assert.ok(reached); assert.equal(calls, 1); assert.equal(execution.result.stderr.length, 0);
    const checkpoint = execution.snapshot();
    for (const patch of [{ diagnostic: false }, { diagnostic: undefined }, { redirect: false }, { mode: 'scalar' }, { patterns: ['x'] }]) {
      const state = JSON.parse(checkpoint); Object.assign(state.frames.at(-1), patch);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands }); await execution.run();
    assert.equal(calls, 1); assert.equal(new TextDecoder().decode(execution.result.stdout), '2');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'x$(descriptor)1: ambiguous redirect\n');
  } finally { await fs.destroy(); }
});

for (const source of [': <&abc', ': <&{a,b}']) test(`diagnostic expansion does not consume another command admission: ${source}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 1 } });
  try {
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(JSON.parse(execution.snapshot()).commands, 1);
  } finally { await fs.destroy(); }
});

for (const named of [false, true]) for (const signal of ['TERM', 'KILL'] as const) test(`diagnostic reporting can be interrupted: named=${named}, signal=${signal}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `i=0; : ${named ? '{fd}' : ''}<&x$((i++)); printf BAD`;
  let execution = new DurableExecution(source, { fs, commands }), reached = false;
  try {
    for (let steps = 0; steps < 100; steps++) if ((await execution.step()).kind === 'before-redirection-error') { reached = true; break; }
    assert.ok(reached);
    execution.deliverSignal(signal, '0');
    for (let steps = 0; steps < 100 && execution.executionState !== 'finished'; steps++) {
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands });
      await execution.step();
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, signal === 'TERM' ? 143 : 137);
    assert.equal(execution.result.stdout.length, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(JSON.parse(execution.snapshot()).variables.i, named ? '1' : '2');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`diagnostic expansion preserves raw operand bytes and backtick spelling, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = Uint8Array.from([...new TextEncoder().encode(': <&"`printf \'\\377\'`"; : <&"'), 255, ...new TextEncoder().encode('$((1+1))"')]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let steps = 0; steps < 500 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.deepEqual([...execution.result.stderr], [...new TextEncoder().encode('`printf \'\\377\'`: ambiguous redirect\n'), 255, ...new TextEncoder().encode('2: ambiguous redirect\n')]);
  } finally { await fs.destroy(); }
});
