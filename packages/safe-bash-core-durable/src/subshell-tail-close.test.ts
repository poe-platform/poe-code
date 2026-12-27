import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const body of [
  '(:; cat) <&4', '(exec <&4; cat)', '(: && cat) <&4', '(false || cat) <&4', '( (:; cat) ) <&4',
  '(:; cat) <&4 | cat', '(trap \'trap "printf exit" EXIT\' DEBUG; cat) <&4',
]) for (const restore of [false, true]) test(`a terminal subshell command releases excluded writers after its prelude: ${body}, restore=${restore}`, { timeout: 1000 }, async context => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'cat', async execute(command) {
    calls++; for await (const chunk of command.stdin) await command.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = `coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3;
    ${body} & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, signal: context.signal, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 2500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: context.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, body.includes(' | cat') ? 3 : 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const [body, expected] of [
  ['(:; inspect)', true], ['( (:; inspect) )', true],
  ['! (:; inspect)', true], ['! (inspect)', true],
  ['( ! (:; inspect) )', false], ['( ! inspect)', false], ['! (:; inspect) && :', false],
  ['(:; (:; inspect))', false], ['(:; inspect) && :', false],
  ['{ (:; inspect); :; }', false], ['(:; inspect; :)', false],
  ['(:; inspect <&0)', false], ['(trap : EXIT; inspect)', false],
  ['(trap \'trap "printf exit" EXIT\' DEBUG; inspect)', true],
] as const) test(`subshell replacement retains the caller's outstanding work: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, closed = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'inspect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = `coproc WORK { read -r done; }; worker=$WORK_PID; exec 3>&60; ${body} & reader=$!; wait "$reader"; printf 'done\n' >&60; wait "$worker"`;
  let execution = new DurableExecution(source, { fs, commands }), invocation: string | undefined, owner: string | undefined, descriptor: string | undefined;
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      const task = event.task ? state.tasks[event.task] : undefined;
      if (event.kind === 'before-invocation' && task?.frames.some(frame => frame.kind === 'simple' && frame.args[0] === 'inspect' && frame.invocation?.id === event.invocation)) {
        invocation = event.invocation; owner = event.task; descriptor = task.fds['3'];
      }
      if (event.kind === 'before-pipe-close' && event.task === owner && event.descriptor === descriptor && calls === 0) closed = true;
      if (event.kind === 'command-started' && event.invocation === invocation) assert.equal(closed, expected);
      execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.ok(invocation); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});

for (const body of ['(trap \'trap "printf exit" EXIT\' DEBUG; emit)', '(trap \'trap "printf exit" EXIT\' DEBUG; missing_command_927)'])
  for (const restore of [false, true]) test(`root subshell replacement preserves its parent EXIT handler: ${body}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'emit', async execute(context) { calls++; await context.stdout.write(new Uint8Array([120])); return { exitCode: 0 }; } }]);
    const source = `trap 'printf outer' EXIT; ${body}; printf after`;
    try {
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      const missing = body.includes('missing'); assert.equal(calls, missing ? 0 : 1);
      assert.equal(new TextDecoder().decode(execution.result.stdout), missing ? 'afterouter' : 'xafterouter');
    } finally { await fs.destroy(); }
  });

test('subshell replacement receipts retain their exact owning scope', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'inspect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = '(:; inspect)'; let execution = new DurableExecution(source, { fs, commands }), reached = false;
  try {
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-invocation') { reached = true; break; }
    assert.ok(reached); const checkpoint = execution.snapshot();
    for (const target of [-1, 0, 100, '2', true]) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame: Snapshot['frames'][number] = state.frames.at(-1)!;
      assert.equal(frame.kind, 'simple');
      if (frame.kind === 'simple') { assert.equal(frame.replacementScope, 2); Object.assign(frame, { replacementScope: target }); }
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await execution.run()).exitCode, 0); assert.equal(calls, 1);
  } finally { await fs.destroy(); }
});

for (const signal of ['TERM', 'KILL'] as const) for (const completed of [false, true])
  test(`subshell replacement tolerates ${signal}, completed=${completed}`, async () => {
    const fs = createMemoryFuseFileSystem(); let calls = 0, sent = false;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'cat', async execute(context) {
      calls++; for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = 'coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3; (:; cat) <&4 & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"';
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    try {
      for (let count = 0; count < 2500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
        const task = event.task ? state.tasks[event.task] : undefined;
        if (!sent && task?.frames.some(frame => frame.kind === 'simple' && frame.replacementScope !== undefined) &&
          (completed ? event.kind === 'after-command' && task.frames.at(-1)?.kind === 'unwind' : event.kind === 'before-pipe-close')) {
          sent = true; execution.deliverSignal(signal, '0');
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(sent, true); assert.equal(execution.executionState, 'finished'); assert.ok(calls >= (completed ? 2 : 1) && calls <= 2);
      assert.equal(execution.result.exitCode, signal === 'TERM' ? 143 : 137);
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });
