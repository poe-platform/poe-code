import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { resolveFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Bash 5.2 replaces a sole external command in an explicit subshell.
for (const body of ['(cat <&4)', '(command cat <&4)', '(cat) <&4', '( (cat) ) <&4', '(cat <&4) | cat'])
  for (const restore of [false, true]) test(`sole subshell command releases flagged writer before EOF: ${body}, restore=${restore}`, { timeout: 1000 }, async context => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(command) {
      calls++; for await (const chunk of command.stdin) await command.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = `coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3;
      ${body} & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands, signal: context.signal, limits: { maxPipelineBytes: 1 } });
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: context.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      assert.equal(calls, body.includes('|') ? 3 : 2);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

for (const body of ['(inspect; read -r value <&3; printf "%s\\n" "$value")', '(inspect) && read -r value <&3 && printf "%s\\n" "$value"'])
  test(`subshells retain inherited descriptors for later shell commands: ${body}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'inspect', async execute(context) {
      calls++; await assert.rejects(resolveFusePath(context.fs, '/dev/fd/3'), { code: 'ENOENT' }); return { exitCode: 0 };
    } }]);
    const source = `coproc WORK { printf 'payload\n'; read -r done; }; worker=$WORK_PID; exec 3<&63;
      ${body} & reader=$!; exec 3<&- 63<&-; wait "$reader"; printf 'done\n' >&60; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
      for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'payload\n');
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

test('pipeline coordinator close receipts reject invalid ownership before restore', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; (cat <&4) | cat & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } }), owner: string | undefined;
  try {
    for (let count = 0; count < 500; count++) {
      const event = await execution.step();
      if (event.kind === 'before-pipe-close' && event.task && (JSON.parse(execution.snapshot()) as Snapshot).tasks[event.task]?.frames.some(frame => frame.kind === 'pipeline-join' && frame.close === event.descriptor)) { owner = event.task; break; }
    }
    assert.ok(owner); const checkpoint = execution.snapshot();
    for (const mode of ['descriptor', 'phase', 'parent']) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const task: Snapshot['tasks'][string] = state.tasks[owner]!;
      const frame = task.frames.findLast(frame => frame.kind === 'pipeline-join')!;
      assert.equal(frame.kind, 'pipeline-join');
      if (mode === 'descriptor') frame.close = 'stdout';
      else if (mode === 'phase') frame.phase = 'start';
      else task.parent = owner;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    assert.equal((await execution.run()).exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) test(`pipeline coordinator close can unwind after ${signal}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; (cat <&4) | cat & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } }), sent = false;
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-pipe-close' && event.task && (JSON.parse(execution.snapshot()) as Snapshot).tasks[event.task]?.frames.some(frame => frame.kind === 'pipeline-join' && frame.close === event.descriptor)) {
        sent = true; execution.deliverSignal(signal, '0');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, signal === 'TERM' ? 143 : 137);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

test('pipeline close ownership survives the parent entering another subshell', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; ( ( (cat <&4) ) ) | cat & (for i in {1..20}; do :; done); reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } }), hidden = false;
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      if (event.kind === 'before-pipe-close' && event.task && state.tasks[event.task]?.frames.some(frame => frame.kind === 'pipeline-join' && frame.close === event.descriptor)) {
        hidden ||= state.frames.some(frame => frame.kind === 'subshell' && frame.saved?.jobs.some(job => job.id === event.task));
      }
      execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(hidden, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
