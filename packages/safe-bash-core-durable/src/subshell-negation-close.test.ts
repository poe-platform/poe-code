import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const body of [
  '! (:; cat) <&4', '! (exec <&4; cat)', '! (cat) <&4', '! (cat <&4)',
  '! ( (:; cat) ) <&4', '! (:; cat) <&4 | cat',
]) for (const restore of [false, true]) test(`outer negation preserves standalone subshell endpoint release: ${body}, restore=${restore}`, { timeout: 1000 }, async context => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'cat', async execute(command) {
    calls++; for await (const chunk of command.stdin) await command.stdout.write(chunk); return { exitCode: 0 };
  } }]);
  const source = `coproc WORK { cat; }; worker=$WORK_PID; exec 3>&60 4<&63; printf x >&3;
    ${body} & reader=$!; exec 3>&- 4<&- 60>&-; wait "$reader"; observed=$?; wait "$worker"; printf ":%s" "$observed"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, signal: context.signal, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 2500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: context.signal, invocations: execution.invocations, fileOpenings: execution.fileOpenings, descriptorResolutions: execution.descriptorResolutions });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(calls, body.includes(' | cat') ? 3 : 2);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'x:0');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
