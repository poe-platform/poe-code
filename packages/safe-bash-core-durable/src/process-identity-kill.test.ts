import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const body of ['(kill_parent)', 'value=$(kill_parent)', '( (kill_parent) )', '{ owner=$BASHPID; (kill_parent); record wrong; } & wait "$!"']) {
  for (const restore of [false, true]) test(`KILL of a saved parent cancels foreground scopes: ${body}, restore=${restore}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [], commands = new CommandRegistry([
      { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = `owner=$BASHPID; trap 'record parent-exit' EXIT; kill_parent() { trap 'record child-exit' EXIT; kill -KILL "$owner"; kill -STOP "$BASHPID"; record wrong; }; ${body}; record after`;
    let execution = new DurableExecution(source, { fs, commands }), stopped = false;
    try {
      for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (event.kind === 'signal' && event.action === 'stop') {
          stopped = true; execution.deliverSignal('KILL', event.task ?? '0');
        }
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(stopped, false, 'a killed owner must not wait for its stopped foreground child');
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, body.includes('&') ? [['after'], ['parent-exit']] : []);
      assert.equal(execution.result.exitCode, body.includes('&') ? 0 : 137);
      assert.equal(execution.result.stderr.length, 0);
    } finally { await fs.destroy(); }
  });
}
