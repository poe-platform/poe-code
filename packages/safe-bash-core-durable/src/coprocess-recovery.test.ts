import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded with Bash; the second read keeps both directions open for the handshake.
for (const restore of [false, true]) test(`coprocess exchanges bounded streams without replay (restore=${restore})`, async () => {
  const fs = createMemoryFuseFileSystem(), printf = createPrintfCommand();
  let calls = 0;
  const commands = new CommandRegistry([{ ...printf, execute: context => { calls++; return printf.execute(context); } }]);
  const source = `coproc worker { read -r line; printf 'reply:%s\\n' "$line"; read -r finish; };
    pid=$worker_PID; printf 'hello\\n' >&"\${worker[1]}";
    read -r response <&"\${worker[0]}"; printf '<%s>\\n' "$response";
    printf 'done\\n' >&"\${worker[1]}"; wait "$pid"; printf 'status:%s\\n' "$?"`;
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '<reply:hello>\nstatus:0\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
    assert.equal(execution.result.exitCode, 0); assert.equal(calls, 5);
    const snapshot = JSON.parse(execution.snapshot());
    assert.deepEqual(snapshot.tasks, {}); assert.deepEqual(snapshot.pipes, {});
    assert.deepEqual(snapshot.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});

for (const point of ['before-coprocess', 'before-coprocess-array', 'before-coprocess-pid', 'before-coprocess-cleanup']) test('coprocess run pauses and restores at ' + point, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reached = Promise.withResolvers<void>();
  const source = `coproc worker { read -r x; }; pid=$!; printf 'done\n' >&60; wait "$pid"`;
  const printf = createPrintfCommand(); let calls = 0;
  const commands = new CommandRegistry([{ ...printf, execute: context => { calls++; return printf.execute(context); } }]);
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === point) { reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    const snapshot = execution.snapshot(); controller.abort(); await assert.rejects(running);
    const restored = DurableExecution.restore(source, snapshot, { fs, commands });
    await restored.run(); assert.equal(restored.result.exitCode, 0);
    assert.equal(restored.result.stderr.length, 0); assert.equal(calls, 1);
    const state = JSON.parse(restored.snapshot());
    assert.deepEqual(state.tasks, {}); assert.deepEqual(state.pipes, {}); assert.deepEqual(state.retainedEndpoints, []);
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});
