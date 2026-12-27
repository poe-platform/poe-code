import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { resolveFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

const source = `coproc worker { read -r x; }; pid=$worker_PID; printf 'done\n' >&60; wait "$pid"`;

test('coprocess snapshots reject invalid startup ownership before executing a command', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    const execution = new DurableExecution(source, { fs, commands });
    while ((await execution.step()).kind !== 'before-coprocess-array') { /* reach allocated pipes */ }
    const checkpoint = execution.snapshot();
    const mutations: ((snapshot: Snapshot) => void)[] = [
      state => { state.jobs[0]!.coprocess!.name = ''; },
      state => { state.jobs[0]!.coprocess!.read = -1; },
      state => { state.jobs[0]!.coprocess!.write = state.jobs[0]!.coprocess!.read; },
      state => { state.jobs[0]!.coprocess!.ready = true; },
      state => { const frame = state.frames.at(-1)!; if (frame.kind === 'coproc') frame.child = '999'; },
      state => { const frame = state.frames.at(-1)!; if (frame.kind === 'coproc') frame.name = 'different'; },
      state => { const task = state.tasks['3']!, frame = task.frames[task.scope]!; if (frame.kind === 'background') delete frame.coprocess; },
      state => { const task = state.tasks['3']!, frame = task.frames[task.scope]!; if (frame.kind === 'background') frame.foreground = true; },
      state => { state.frames.pop(); },
      state => { const frame = state.frames.at(-1)!; if (frame.kind === 'coproc') state.frames.push({ kind: 'coproc-cleanup', script: frame.script, list: frame.list, command: frame.command, child: '1', phase: 'fds' }); },
      state => { state.tasks['3']!.endpoints.pop(); },
      state => { state.retainedEndpoints.pop(); },
    ];
    for (const [index, mutate] of mutations.entries()) {
      const snapshot: Snapshot = JSON.parse(checkpoint); mutate(snapshot);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { fs, commands }), /Invalid/, `mutation ${index}`);
    }
    await execution.run();
  } finally { await fs.destroy(); }
});

for (const limits of [{ maxTasks: 0 }, { maxJobs: 0 }, { maxPipelineBytes: 0 }]) test(`coprocess checks allocation budget ${JSON.stringify(limits)} before launch`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    const execution = new DurableExecution('coproc { :; }', { fs, commands, limits });
    await assert.rejects(execution.run(), /limit|capacity/);
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

for (const prefix of ['', 'result=$(', '(']) test('external commands cannot inherit original coprocess slots: ' + prefix, async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'inspect', execute: async context => {
    calls++;
    await assert.rejects(resolveFusePath(context.fs, '/dev/fd/63'));
    const duplicate = await resolveFusePath(context.fs, '/dev/fd/3'); await duplicate.forget();
    return { exitCode: 0 };
  } }]);
  const source = `coproc worker { read -r x; }; pid=$!; exec 3<&63; ${prefix}inspect${prefix ? ')' : ''}; printf 'done\n' >&60; wait "$pid"; exec 3<&-`;
  try {
    let execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
