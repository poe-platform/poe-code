import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const restore of [false, true]) test(`repeated broken-pipe writes retain one pending SIGPIPE, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'false', execute: () => ({ exitCode: 1 }) }, { name: 'true', execute: () => ({ exitCode: 0 }) }]);
  const source = `enable -n false true; set -E; trap 'printf "E:%s;" "$?"' ERR; ( trap 'printf "X:%s;" "$?"' EXIT; false ) | true; printf done`;
  let execution = new DurableExecution(source, { fs, commands }), broken = false;
  try {
    for (let steps = 0; steps < 1000 && execution.executionState !== 'finished'; steps++) {
      await execution.step();
      const checkpoint = execution.snapshot(), state = JSON.parse(checkpoint);
      for (const task of [state, ...Object.values(state.tasks)] as { signals: string[] }[]) {
        broken ||= task.signals.includes('PIPE');
        assert.equal(task.signals.filter(signal => signal === 'PIPE').length, Number(task.signals.includes('PIPE')));
      }
      if (restore) execution = DurableExecution.restore(source, checkpoint, { fs, commands, invocations: execution.invocations });
    }
    assert.ok(broken); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'done'); assert.equal(execution.result.stderr.length, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).pipes, {});
  } finally { await fs.destroy(); }
});
