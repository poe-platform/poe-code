import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 decoded-operand failures, including prior observable output.
const cases = [
  {"source": "printf before; printf %s \"${v:-$'\\x27'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-'}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\\x27'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-'}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'abc\\x27def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-abc'def}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'abc\\x27def'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-abc'def}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'\\x60'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-`}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\\x60'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-`}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'\\x5c'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\\}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\\x5c'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\\}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'${x'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-${x}\"\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'${x'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-${x}\"\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'$(printf x'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "v=selected; printf before; printf %s \"${v:-$'$(printf x'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; printf %s \"${v:-$'\\x27a}b\\x27'}\"; printf :done", "stdout": "before'a}b':done", "stderr": "", "status": 0},
  {"source": "v=selected; printf before; printf %s \"${v:-$'\\x27a}b\\x27'}\"; printf :done", "stdout": "beforeselected:done", "stderr": "", "status": 0},
  {"source": "printf before; x=\"${v:-$'\\x27'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-'}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; x=\"${v:-$'\\x27'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-'}\"\n", "status": 1},
  {"source": "printf before; declare x=\"${v:-$'\\x27'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-'}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; declare x=\"${v:-$'\\x27'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-'}\"\n", "status": 1},
  {"source": "printf before; a=(\"${v:-$'\\x27'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; a=(\"${v:-$'\\x27'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf child; printf %s \"${v:-$'\\x27'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"$(printf child; printf %s \"${v:-$'\\x27'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'\\x27'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'\\x27'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'\\x27'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'\\x27'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `''\n", "status": 1},
  {"source": "printf before; x=\"${v:-$'\\x60'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-`}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; x=\"${v:-$'\\x60'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-`}\"\n", "status": 1},
  {"source": "printf before; declare x=\"${v:-$'\\x60'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-`}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; declare x=\"${v:-$'\\x60'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-`}\"\n", "status": 1},
  {"source": "printf before; a=(\"${v:-$'\\x60'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; a=(\"${v:-$'\\x60'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf child; printf %s \"${v:-$'\\x60'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"$(printf child; printf %s \"${v:-$'\\x60'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'\\x60'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'\\x60'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'\\x60'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'\\x60'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching ``'\n", "status": 1},
  {"source": "printf before; x=\"${v:-$'\\x5c'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\\}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; x=\"${v:-$'\\x5c'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-\\}\"\n", "status": 1},
  {"source": "printf before; declare x=\"${v:-$'\\x5c'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-\\}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; declare x=\"${v:-$'\\x5c'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-\\}\"\n", "status": 1},
  {"source": "printf before; a=(\"${v:-$'\\x5c'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; a=(\"${v:-$'\\x5c'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf child; printf %s \"${v:-$'\\x5c'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"$(printf child; printf %s \"${v:-$'\\x5c'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'\\x5c'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'\\x5c'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'\\x5c'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'\\x5c'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; x=\"${v:-$'${x'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-${x}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; x=\"${v:-$'${x'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in \"${v:-${x}\"\n", "status": 1},
  {"source": "printf before; declare x=\"${v:-$'${x'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-${x}\"\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; declare x=\"${v:-$'${x'}\"; printf :done", "stdout": "before", "stderr": "bad substitution: no closing `}' in x=\"${v:-${x}\"\n", "status": 1},
  {"source": "printf before; a=(\"${v:-$'${x'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; a=(\"${v:-$'${x'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf child; printf %s \"${v:-$'${x'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"$(printf child; printf %s \"${v:-$'${x'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'${x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'${x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'${x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'${x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `}'\n", "status": 1},
  {"source": "printf before; x=\"${v:-$'$(printf x'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; x=\"${v:-$'$(printf x'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; declare x=\"${v:-$'$(printf x'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; declare x=\"${v:-$'$(printf x'}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; a=(\"${v:-$'$(printf x'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; a=(\"${v:-$'$(printf x'}\"); printf :done", "stdout": "before", "stderr": "array assign: unexpected EOF while looking for matching `\"'\n", "status": 1},
  {"source": "printf before; printf %s \"$(printf child; printf %s \"${v:-$'$(printf x'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"$(printf child; printf %s \"${v:-$'$(printf x'}\")\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'$(printf x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-$(printf child; printf %s \"${v:-$'$(printf x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'$(printf x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1},
  {"source": "v=selected; outer=selected; printf before; printf %s \"${outer:-<(printf child; printf %s \"${v:-$'$(printf x'}\")}\"; printf :done", "stdout": "before", "stderr": "command substitution: unexpected EOF while looking for matching `)'\n", "status": 1}
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`decoded delimiter diagnostics ${index}, restore=${restore}`, async () => {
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

for (const operand of ['\\x27', '\\x60', '\\x5c', '${x', '$(record forbidden']) test(`decoded delimiter failures retain byte source and signal decisions: ${operand}`, async () => {
  const fs = createMemoryFuseFileSystem(), calls: string[] = [];
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'record', execute(context) { calls.push(context.args[0]!); return { exitCode: 0 }; } }]);
  const text = `v=selected; record before; trap 'v=changed; record signal' USR1; printf %s "\${v:-$'X${operand}'}"; record after`;
  const source = Uint8Array.from(new TextEncoder().encode(text).map(byte => byte === 88 ? 255 : byte));
  let execution = new DurableExecution(source, { fs, commands }), signalled = false;
  try {
    for (let steps = 0; steps < 300 && execution.executionState !== 'finished'; steps++) {
      const event = await execution.step();
      if (!signalled && event.kind === 'before-bad-substitution') {
        assert.deepEqual(calls, ['before']);
        const previous = JSON.parse(execution.snapshot()); previous.version = 311;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(previous), { fs, commands }), /snapshot/i);
        execution.deliverSignal('USR1'); signalled = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations });
    }
    assert.equal(signalled, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.deepEqual(calls, ['before', 'signal']); assert.equal(execution.result.stdout.length, 0);
    if (!operand.startsWith('$(')) assert.ok(execution.result.stderr.includes(255));
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
