import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const point of ['before-coprocess', 'before-coprocess-array', 'before-coprocess-pid']) test('parent termination recovers during coprocess startup: ' + point, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = 'coproc worker { read -r x; }; wait "$!"';
  let sent = false, execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === point) { execution.deliverSignal('TERM', '0'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 143); assert.equal(execution.result.stderr.length, 0);
    const snapshot = JSON.parse(execution.snapshot());
    assert.deepEqual(snapshot.tasks, {}); assert.deepEqual(snapshot.pipes, {}); assert.deepEqual(snapshot.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});

test('coprocess pipelines cancel every blocked stage and retain EXIT and wait status across restore', async () => {
  const fs = createMemoryFuseFileSystem(), records: string[] = [], stops: (() => void)[] = [];
  let calls = 0, aborted = 0, sent = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async context => {
      calls++; const done = Promise.withResolvers<void>(); stops.push(done.resolve);
      context.signal!.addEventListener('abort', () => { aborted++; done.resolve(); }, { once: true });
      await done.promise; return { exitCode: 0 };
    } },
    { name: 'record', execute: context => { records.push(context.args.join(':')); return { exitCode: 0 }; } },
  ]);
  const source = `coproc worker { trap 'record child "$?"' EXIT; gate | gate; }; pid=$!; wait "$pid"; record status "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'command-started' && calls === 2) {
        const snapshot: Snapshot = JSON.parse(execution.snapshot());
        execution.deliverSignal('TERM', snapshot.jobs[0]!.id); sent = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(calls, 2); assert.equal(aborted, 2); assert.deepEqual(records, ['child:143', 'status:143']);
    const snapshot = JSON.parse(execution.snapshot());
    assert.deepEqual(snapshot.tasks, {}); assert.deepEqual(snapshot.pipes, {});
  } finally { for (const stop of stops) stop(); await fs.destroy(); }
});

for (const source of [
  `coproc worker { printf 'abc\n' | while read -r line; do printf 'reply:%s\n' "$line"; done; read -r finish; }; pid=$!; read -r line <&63; printf '%s\n' "$line"; printf 'done\n' >&60; wait "$pid"`,
  `coproc worker printf 'abc\n'; wait "$!"`,
  'type coproc; command -V coproc',
]) test('coprocess command and pipeline forms restore: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    if (source.startsWith('type')) {
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'coproc is a shell keyword\ncoproc is a shell keyword\n');
      assert.equal(execution.result.exitCode, 0);
    } else if (source.startsWith('coproc worker printf')) {
      assert.equal(new TextDecoder().decode(execution.result.stderr), 'worker: command not found\n');
      assert.equal(execution.result.exitCode, 127);
    } else {
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'reply:abc\n');
      assert.equal(execution.result.exitCode, 0);
    }
  } finally { await fs.destroy(); }
});

// Bash can overwrite its launch PID while expanding this nameref. The durable
// task identity remains stable through that expansion and must remain waitable.
test('PID reference substitutions retain the original coprocess identity', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `declare -n worker_PID='pids[$(printf 2)]'; coproc worker { read -r x; }; pid=$!; [[ \${pids[2]} == "$pid" ]]; printf 'same:%s\\n' "$?"; printf 'done\\n' >&60; wait "$pid"; printf 'status:%s:after:%s\\n' "$?" "\${worker_PID-unset}"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'same:0\nstatus:0:after:unset\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('a trapped signal cannot replace coprocess ownership halfway through publication', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  const source = `trap 'coproc b { :; }' USR1; coproc a { read -r x; }; pid=$a_PID; printf 'done\n' >&60; wait "$pid"`;
  let execution = new DurableExecution(source, { fs, commands }), sent = false;
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!sent && event.kind === 'before-coprocess-array') { execution.deliverSignal('USR1', '0'); sent = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), "warning: execute_coproc: coproc [3:a] still exists\n");
  } finally { await fs.destroy(); }
});
