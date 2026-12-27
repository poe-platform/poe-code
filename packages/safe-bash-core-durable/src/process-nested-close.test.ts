import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const body of [
  'cat < <(:) <&4', 'cat < <(:) < <(:) <&4', 'cat <&4 5< <(:)',
  'cat <&4 > >(cat)', 'trap \'trap "printf exit" EXIT\' DEBUG; cat < <(:) <&4',
  'f(){ cat < <(:) <&4; }; f', 'f(){ cat <&4; }; f < <(:)',
  'f(){ local value=x; cat <&4; }; f < <(:)', 'f(){ cat <&4; } < <(:); f',
]) for (const restore of [false, true]) test(`terminal process command releases excluded writers with nested substitutions: ${body}, restore=${restore}`, { timeout: 1000 }, async context => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(command) {
    calls++; for await (const chunk of command.stdin) await command.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = `coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3;
    cat < <(${body}) & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, signal: context.signal, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 2500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: context.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, body.includes('> >(cat)') ? 4 : 3);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

test('nested process replacement cannot close an endpoint retained by its invocation', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
    calls++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; cat < <(cat < <(:) <&4) & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } }), checked = false;
  try {
    for (let count = 0; count < 2500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      const task = event.task ? state.tasks[event.task] : undefined;
      const frame: Snapshot['frames'][number] | undefined = task?.frames.at(-1);
      if (!checked && event.kind === 'before-pipe-close' && frame?.kind === 'simple' && frame.replacement && frame.close && frame.invocation) {
        const retained = frame.invocation.context.fds['0']!;
        assert.ok(task!.endpoints.includes(retained)); assert.notEqual(frame.close, retained);
        frame.close = retained; checked = true;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished'); assert.equal(calls, 3);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) for (const completed of [false, true])
  test(`nested replacement releases every pipe after ${signal}, completed=${completed}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0, sent = false;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; cat < <(cat <&4 > >(cat)) & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    try {
      for (let count = 0; count < 2500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
        const task = event.task ? state.tasks[event.task] : undefined;
        if (!sent && task?.frames.some(frame => frame.kind === 'and-or' && frame.processes?.length) &&
          (completed ? event.kind === 'after-command' && task.frames.at(-1)?.kind === 'unwind' :
            event.kind === 'before-pipe-close' && task.frames.some(frame => frame.kind === 'simple' && frame.close === event.descriptor))) {
          sent = true; execution.deliverSignal(signal, '0');
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(sent, true); assert.equal(execution.executionState, 'finished'); assert.ok(calls >= 2 && calls <= 4);
      assert.equal(execution.result.exitCode, signal === 'TERM' ? 143 : 137);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });
