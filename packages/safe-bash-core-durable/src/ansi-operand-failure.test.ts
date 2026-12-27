import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 decoded-operand failures, including prior observable output.
const cases = [
  {"source": "printf before; printf %s \"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'\\\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'abc\"def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-abc\"def}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'a}b'}\"; printf :done", "stdout": "beforeab}:done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-$'${u:-a}'}\"; printf :done", "stdout": "beforea:done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-$'<( printf a )'}\"; printf :done", "stdout": "before<( printf a ):done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-$'\\x27a}b\\x27'}\"; printf :done", "stdout": "before'a}b':done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-$'\\x7d'}\"; printf :done", "stdout": "before}:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\\\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'abc\"def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-abc\"def}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'a}b'}\"; printf :done", "stdout": "beforeselectedb}:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf before; printf %s \"${v:-$'${u:-a}'}\"; printf :done", "stdout": "beforeselected:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf before; printf %s \"${v:-$'<( printf a )'}\"; printf :done", "stdout": "beforeselected:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\\x27a}b\\x27'}\"; printf :done", "stdout": "beforeselected:done", "stderr": "", "status": 0},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\\x7d'}\"; printf :done", "stdout": "beforeselected}:done", "stderr": "", "status": 0},
  {"source": "printf before; printf %s \"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; x=\"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; declare x=\"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; export x=\"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; : <&\"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; f(){ local x=\"${v:-$'\"'}\"; }; f; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; printf %s pre\"${v:-$'\"'}\"post; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in pre\"${v:-\"}\"post\n", "status": 1},
  {"source": "printf before; x=pre\"${v:-$'\"'}\"post; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in pre\"${v:-\"}\"post\n", "status": 1},
  {"source": "printf before; declare x=pre\"${v:-$'\"'}\"post; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=pre\"${v:-\"}\"post\n", "status": 1},
  {"source": "printf before; export x=pre\"${v:-$'\"'}\"post; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=pre\"${v:-\"}\"post\n", "status": 1},
  {"source": "printf before; : <&pre\"${v:-$'\"'}\"post; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in pre\"${v:-\"}\"post\n", "status": 1},
  {"source": "printf before; f(){ local x=pre\"${v:-$'\"'}\"post; }; f; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=pre\"${v:-\"}\"post\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'abc\"def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-abc\"def}\"\n", "status": 1},
  {"source": "printf before; x=\"${v:-$'abc\"def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-abc\"def}\"\n", "status": 1},
  {"source": "printf before; declare x=\"${v:-$'abc\"def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-abc\"def}\"\n", "status": 1},
  {"source": "printf before; export x=\"${v:-$'abc\"def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-abc\"def}\"\n", "status": 1},
  {"source": "printf before; : <&\"${v:-$'abc\"def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-abc\"def}\"\n", "status": 1},
  {"source": "printf before; f(){ local x=\"${v:-$'abc\"def'}\"; }; f; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-abc\"def}\"\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf effect >&2)${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"$(printf effect 1>&2)${v:-\"}\"\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf effect >&2)\" \"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "effectbad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'\"'}\" \"$(printf effect >&2)\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; a[0]=\"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; declare -a a=([0]=\"${v:-$'\"'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; declare -A a; a[\"${v:-$'\"'}\"]=value; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in a[\"${v:-\"}\"]=value\n", "status": 1},
  {"source": "printf before; ( printf %s \"${v:-$'\"'}\" ); printf :done", "stdout": "before:done", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 0},
  {"source": "printf before; printf %s \"$(printf child; printf %s \"${v:-$'\"'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; if printf %s \"${v:-$'\"'}\"; then printf then; fi; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; ! printf %s \"${v:-$'\"'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'\"'}\" | :; printf :done", "stdout": "before:done", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 0},
  {"source": "trap \"printf EXIT\" EXIT; printf before; printf %s \"${v:-$'\"'}\"; printf :done", "stdout": "beforeEXIT", "stderr": "bad substitution: no closing `}' in \"${v:-\"}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${x:-$(printf child; printf %s \"${v:-$'\"'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "printf before; printf %s \"${x:-<(printf child; printf %s \"${v:-$'\"'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "printf before; a=(before \"${v:-$'\"'}\" after); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; declare -A a=([\"${v:-$'\"'}\"]=value); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf outer; printf %s \\\"$(printf child; printf %s \"${v:-$'\"'}\")\\\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; printf %s \"${x:-'$(printf child; printf %s \"${v:-$'\"'}\")'}\"; printf :done", "stdout": "", "stderr": "bash: -c: line 1: unexpected EOF while looking for matching `''\n", "status": 2},
  {"source": "x=selected; printf before; printf %s \"${x:-$(printf child; printf %s \"${v:-$'\"'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "x=selected; printf before; printf %s \"${x:-<(printf child; printf %s \"${v:-$'\"'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "x=selected; printf before; a=(before \"${v:-$'\"'}\" after); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "x=selected; printf before; declare -A a=([\"${v:-$'\"'}\"]=value); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "x=selected; printf before; printf %s \"$(printf outer; printf %s \\\"$(printf child; printf %s \"${v:-$'\"'}\")\\\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "x=selected; printf before; printf %s \"${x:-'$(printf child; printf %s \"${v:-$'\"'}\")'}\"; printf :done", "stdout": "", "stderr": "bash: -c: line 1: unexpected EOF while looking for matching `''\n", "status": 2}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`decoded operand diagnostics ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    if (fixture.status === 2) { assert.throws(() => new DurableExecution(fixture.source, { fs, commands }), SyntaxError); return; }
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let steps = 0; steps < 500 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const mode of ['scalar', 'substitution', 'array']) for (const bytes of [false, true]) test(`decoded fatal decisions retain prior effects across signals, mode=${mode}, bytes=${bytes}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', async execute(context) {
    calls.push(context.args[0]!);
    if (context.args[0] === 'prior') await context.stdout.write(new TextEncoder().encode('value'));
    return { exitCode: 0 };
  } }]);
  const bad = '"${v:-$\'X"\'}"';
  const command = mode === 'scalar' ? `printf %s "$(record prior)" ${bad} "$(record forbidden)"`
    : mode === 'array' ? `declare -a a=(${bad})` : `printf %s "$(record forbidden; printf %s ${bad})"`;
  const text = `record before; trap 'v=selected; record signal' USR1; ${command}; record after`;
  const source = bytes ? Uint8Array.from(new TextEncoder().encode(text).map(byte => byte === 88 ? 255 : byte)) : text;
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let steps = 0; steps < 400 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-bad-substitution') {
        assert.deepEqual(calls, mode === 'scalar' ? ['before', 'prior'] : ['before']);
        const forged = JSON.parse(execution.snapshot()); forged.frames.at(-1).source = 'unowned operand';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
        const previous = JSON.parse(execution.snapshot()); previous.version = 310;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }), /snapshot/i);
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(signalled, true);
    assert.equal(execution.result.exitCode, 1); assert.deepEqual(calls, mode === 'scalar' ? ['before', 'prior', 'signal'] : ['before', 'signal']);
    assert.equal(execution.result.stdout.length, 0);
    if (bytes && mode === 'scalar') assert.ok(execution.result.stderr.includes(255));
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
