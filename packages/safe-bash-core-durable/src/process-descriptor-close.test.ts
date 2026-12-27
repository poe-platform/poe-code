import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Recorded Bash 5.2 behavior: final external commands can replace process substitutions.
for (const body of ['cat <&4', ':; cat <&4', ': && cat <&4', 'false || cat <&4', ':\ncat <&4', 'command cat <&4', 'trap : DEBUG; cat <&4', 'trap : RETURN; cat <&4', 'set -e; cat <&4',
  'trap \'trap "printf exit" EXIT\' DEBUG; cat <&4'])
  for (const restore of [false, true]) test(`process substitution releases flagged writers at its final command: ${JSON.stringify(body)}, restore=${restore}`, { timeout: 1000 }, async context => {
    const fs = createMemoryFuseFileSystem(); let calls = 0;
    const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'cat', async execute(command) {
      calls++; for await (const chunk of command.stdin) await command.stdout.write(chunk); return { exitCode: 0 };
    } }]);
    const source = `coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3;
      cat < <(${body}) & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; wait "$worker"`;
    try {
      let execution = new DurableExecution(source, { fs, commands, signal: context.signal, limits: { maxPipelineBytes: 1 } });
      for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: context.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, 3);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'x');
      assert.equal(new TextDecoder().decode(execution.result.stderr), '');
      assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
    } finally { await fs.destroy(); }
  });

for (const [body, expected] of [
  ['inspect', true], [':; inspect', true], [': && inspect', true], [':\ninspect', true],
  ['inspect; :', false], ['(inspect)', false], ['! inspect', false], ['time inspect', false],
  ['if :; then inspect; fi', false], ['eval inspect', false], ['inspect < <(:)', false],
  ['trap : EXIT; inspect', false], ["trap '' EXIT; inspect", false],
  ['trap : ERR; inspect', false], ["trap '' ERR; inspect", false],
  ['trap : USR1; inspect', false], ["trap '' USR1; inspect", true],
  ['trap : DEBUG; inspect', true], ['trap : RETURN; inspect', true],
  ['trap \'trap "printf exit" EXIT\' DEBUG; inspect', true],
  ['trap \'trap "printf err" ERR\' DEBUG; inspect', true],
  ['trap \'trap : USR1\' DEBUG; inspect', true],
  ['trap : EXIT; trap \'trap - EXIT\' DEBUG; inspect', false],
  ['f(){ inspect; }; f', true], ['f(){ inspect; :; }; f', false], ['f(){ inspect; }; f; :', false],
  ['trap : EXIT; f(){ inspect; }; f', false], ['f(){ trap : EXIT; inspect; }; f', true],
  ['f(){ if :; then inspect; fi; }; f', false], ['f(){ local value=x; inspect; }; f', true],
  ['f(){ trap : ERR; inspect; }; f', true], ['f(){ trap : USR1; inspect; }; f', true],
] as const) test(`process substitution retains leases when shell work remains: ${JSON.stringify(body)}`, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0, invocation: string | undefined, owner: string | undefined, descriptor: string | undefined, closed = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'inspect', execute: () => { calls++; return { exitCode: 0 }; } }, { name: 'cat', async execute(context) {
    for await (const chunk of context.stdin) await context.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = `coproc WORK { read -r done; }; worker=$WORK_PID; exec 3>&60;
    cat < <(${body}); printf 'done\n' >&60; wait "$worker"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 2000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), state = JSON.parse(execution.snapshot()) as Snapshot;
      if (event.kind === 'before-invocation' && event.task) {
        const task = state.tasks[event.task];
        if (task?.frames.some(frame => frame.kind === 'simple' && frame.args[0] === 'inspect' && frame.invocation?.id === event.invocation)) {
          invocation = event.invocation; owner = event.task; descriptor = task.fds['3'];
        }
      }
      if (event.kind === 'before-pipe-close' && event.task === owner && event.descriptor === descriptor && calls === 0) closed = true;
      if (event.kind === 'command-started' && event.invocation === invocation) assert.equal(closed, expected);
      execution = DurableExecution.restore(source, JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.ok(invocation); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
