import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash 5.2 output: a final command selects shell replacement before DEBUG.
for (const [body, expected, diagnostic, calls] of [
  ['trap \'trap "printf exit" EXIT\' DEBUG; cat <<<x', 'x\n', '', 2],
  ['trap \'trap "printf exit" EXIT\' DEBUG; missing_command_927', '', 'command not found', 1],
  ['trap \'trap "printf exit" EXIT\' DEBUG; cat <&99', '', 'bad file descriptor', 1],
  ['trap \'trap "printf err" ERR\' DEBUG; fail', '', '', 1],
  ['trap \'trap "printf exit" EXIT\' DEBUG; f(){ cat <<<x; }; f', 'x\nexit', '', 2],
  ['trap \'trap "printf exit" EXIT\' DEBUG; cat <<<x; :', 'x\nexit', '', 2],
  ['trap \'trap "printf exit" EXIT\' DEBUG; :; cat <<<x', 'x\nexit', '', 2],
  ['trap \'trap "printf exit" EXIT\' DEBUG; command cat <<<x', 'x\n', '', 2],
  ['trap \'trap "printf exit" EXIT\' DEBUG; exec cat <<<x', 'x\n', '', 2],
] as const) for (const restore of [false, true]) test(`DEBUG retains the selected process replacement: ${body}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(); let invocations = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'fail', execute: () => ({ exitCode: 1 }) }, { name: 'cat', async execute(context) {
    invocations++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = `cat < <(${body})`;
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(invocations, calls);
    assert.equal(new TextDecoder().decode(execution.result.stdout), expected);
    const stderr = new TextDecoder().decode(execution.result.stderr).toLowerCase();
    if (diagnostic) assert.ok(stderr.includes(diagnostic), stderr); else assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const terminal of [false, true]) test(`replacement selection survives DEBUG entry and rejects forged locations: ${terminal}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'emit', async execute(context) { calls++; await context.stdout.write(new Uint8Array([120])); return { exitCode: 0 }; } },
    { name: 'cat', async execute(context) { for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 }; } }]);
  const source = `cat < <(trap 'trap "printf exit" EXIT' DEBUG; emit${terminal ? '' : '; :'})`;
  let execution = new DurableExecution(source, { fs, commands }), owner: string | undefined;
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-enter' && event.signal === 'DEBUG' && event.task) { owner = event.task; break; }
    }
    assert.ok(owner); const checkpoint = execution.snapshot();
    for (const replacement of terminal ? [false, 1, 'true'] : [true]) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame: Snapshot['frames'][number] = state.tasks[owner]!.frames.at(-2)!;
      assert.equal(frame.kind, 'simple');
      if (frame.kind === 'simple') { assert.equal(frame.replacement === true, terminal); Object.assign(frame, { replacement }); }
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    assert.equal((await execution.run()).exitCode, 0); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), terminal ? 'x' : 'xexit');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
