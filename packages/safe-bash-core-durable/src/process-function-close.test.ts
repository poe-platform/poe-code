import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const body of [
  'f(){ cat; }; f <&4', 'f(){ cat; } <&4; f',
  'f(){ cat <&4; }; f', 'f(){ :; cat <&4; }; f', 'f(){ local value=x; cat <&4; }; f',
  'f(){ cat <&4; }; :; f', 'f(){ cat <&4; }; g(){ f; }; g',
  'trap "printf return" RETURN; set -T; f(){ cat <&4; }; f',
  'f(){ trap "printf exit" EXIT; cat <&4; }; f',
]) for (const restore of [false, true]) test(`terminal process function replaces its shell: ${body}, restore=${restore}`, { timeout: 1000 }, async context => {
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
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 3);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const body of ['f(){ trap "printf exit" EXIT; cat <&99; }; f', 'trap "printf return" RETURN; set -T; f(){ missing_command_927; }; f', 'f(){ trap "printf exit" EXIT; missing_command_927; }; f'])
  for (const restore of [false, true]) test(`terminal function launch failure skips replaced shell handlers: ${body}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = `cat < <(${body})`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 1);
      assert.equal(new TextDecoder().decode(execution.result.stdout), '');
      assert.match(new TextDecoder().decode(execution.result.stderr), body.includes('99') ? /bad file descriptor/i : /command not found/);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

for (const terminal of [false, true]) test(`function replacement receipts validate the caller's remaining work: ${terminal}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'emit', async execute(context) { calls++; await context.stdout.write(new Uint8Array([120])); return { exitCode: 0 }; } }, { name: 'cat', async execute(context) {
    for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = `cat < <(f(){ emit; }; f${terminal ? '' : '; :'})`;
  let execution = new DurableExecution(source, { fs, commands }), owner: string | undefined;
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      if (event.kind === 'function-enter') { owner = event.task; break; }
    }
    assert.ok(owner); const checkpoint = execution.snapshot();
    for (const replacement of terminal ? [false, 1, 'true'] : [true]) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const call: Extract<Snapshot['frames'][number], { kind: 'call' }> = state.tasks[owner]!.frames.findLast(frame => frame.kind === 'call')!;
      assert.equal(call.replacement === true, terminal); Object.assign(call, { replacement });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    assert.equal((await execution.run()).exitCode, 0); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

test('an earlier function command cannot forge a replacement redirection scope', async () => {
  const fs = createMemoryFuseFileSystem(); let inspections = 0, emissions = 0;
  const commands = new CommandRegistry([{ name: 'inspect', execute: () => { inspections++; return { exitCode: 0 }; } },
    { name: 'emit', async execute(context) { emissions++; await context.stdout.write(new Uint8Array([120])); return { exitCode: 0 }; } },
    { name: 'cat', async execute(context) { for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 }; } }]);
  const source = 'cat < <(f(){ inspect <<<temporary; emit; }; f)';
  let execution = new DurableExecution(source, { fs, commands }), owner: string | undefined;
  try {
    for (let count = 0; count < 300; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      if (event.kind === 'subshell-enter' && event.task) {
        const task = state.tasks[event.task], frame = task?.frames.at(-1);
        if (frame?.kind === 'subshell' && frame.externalRedirection && task!.frames.some(frame => frame.kind === 'call' && frame.replacement)) { owner = event.task; break; }
      }
    }
    assert.ok(owner); const checkpoint = execution.snapshot(), state = JSON.parse(checkpoint) as Snapshot;
    const frame = state.tasks[owner]!.frames.at(-1)!;
    assert.ok(frame.kind === 'subshell' && frame.externalRedirection && frame.replacement === undefined); frame.replacement = true;
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    assert.equal((await execution.run()).exitCode, 0); assert.equal(inspections, 1); assert.equal(emissions, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
  } finally { await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) for (const completed of [false, true])
  test(`process function replacement tolerates ${signal}, command completed=${completed}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0, sent = false, cleanup = false;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; cat < <(f(){ cat <&4; }; f) & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    try {
      for (let count = 0; count < 2500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
        const task = event.task ? state.tasks[event.task] : undefined;
        if (!sent && task?.frames.some(frame => frame.kind === 'call' && frame.replacement) &&
          (completed ? task.frames.at(-1)?.kind === 'unwind' && event.kind === 'after-command' : event.kind === 'before-pipe-close' && task.frames.some(frame => frame.kind === 'simple' && frame.close === event.descriptor))) {
          sent = true; execution.deliverSignal(signal, '0');
        }
        if (state.frames.at(-1)?.kind === 'coproc-cleanup' && state.frames.at(-2)?.kind === 'unwind') {
          cleanup = true;
          const forged = JSON.parse(execution.snapshot()) as Snapshot;
          const frame = forged.frames.at(-1)!;
          assert.equal(frame.kind, 'coproc-cleanup');
          if (frame.kind === 'coproc-cleanup') frame.child = '0';
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /Invalid durable shell snapshot/);
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
      // Root cancellation reaches children through the scheduler; a queued child may start first.
      assert.ok(calls >= (completed ? 3 : 2) && calls <= 3);
      if (completed) assert.equal(cleanup, true);
      assert.equal(execution.result.exitCode, signal === 'TERM' ? 143 : 137);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });
