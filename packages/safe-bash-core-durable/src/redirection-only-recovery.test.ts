import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('live pause before an empty-command child retains assignments and delays file effects', async () => {
  const source = 'x=assigned {fd}>out';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), reached = Promise.withResolvers<void>();
  const execution = new DurableExecution(source, { fs, commands });
  await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
  const running = execution.run({ onBoundary: event => { if (event.kind === 'subshell-enter') { reached.resolve(); return 'pause'; } } });
  running.catch(error => reached.reject(error));
  try {
    await reached.promise; await execution.pause();
    assert.equal(JSON.parse(execution.snapshot()).variables.x, 'assigned');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'old');
    execution.resume(); await running;
    assert.equal((await readFuseFile(fs, '/out')).length, 0);
    assert.equal(execution.result.exitCode, 0); assert.equal(JSON.parse(execution.snapshot()).variables.fd, undefined);
  } finally { if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

test('empty-command recovery preserves parent assignments without reopening files or replaying subscript commands', async () => {
  const source = `declare -A arr; declare -n fd='arr[$(key)]'; x=assigned {fd}>out; declare -p x; printf '%s' "\${arr-unset}"`;
  const fs = createMemoryFuseFileSystem();
  let calls = 0, opened = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('slot')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!opened && event.kind === 'before-descriptor-variable') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); opened = true;
        const state = JSON.parse(execution.snapshot()) as Snapshot;
        const scope = state.frames.find(frame => frame.kind === 'subshell' && frame.redirectionOnly);
        assert.ok(scope?.kind === 'subshell'); assert.equal(scope.saved!.variables.x, 'assigned');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -- x="assigned"\nunset');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained');
    assert.equal(execution.files.size, 0);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.fds['10'], undefined); assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {});
  } finally { await fs.destroy(); }
});

for (const scope of ['root', 'pipeline', 'background']) for (const signal of [false, true])
  test(`empty-command ${scope} cleanup after ${signal ? 'TERM' : 'fatal descriptor failure'} survives restore`, async () => {
    const body = `x=assigned {fd}>out {bad}<<< text`;
    const source = `set -e; declare -n bad='arr[-1]'; ${scope === 'pipeline' ? `${body} | :` : scope === 'background' ? `${body} & wait "$!"` : body}`;
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
    let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
    try {
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        const event = await execution.step();
        if (signal && !interrupted && event.kind === 'before-descriptor-variable') {
          const saved = JSON.parse(execution.snapshot()) as Snapshot;
          const task = Object.entries(saved.tasks).find(([, task]) => task.frames.some(frame => frame.kind === 'descriptor-binding'));
          execution.deliverSignal('TERM', task?.[0] ?? '0'); interrupted = true;
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(interrupted, signal);
      assert.equal(execution.result.exitCode, scope === 'pipeline' ? 0 : signal ? 143 : 1);
      assert.equal(new TextDecoder().decode(execution.result.stderr), signal ? '' : 'arr[-1]: bad array subscript\n');
      const saved = JSON.parse(execution.snapshot());
      if (scope === 'root') assert.equal(saved.variables.x, 'assigned');
      assert.equal(saved.fds['10'], undefined); assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {}); assert.equal(execution.files.size, 0);
    } finally { await fs.destroy(); }
  });

for (const source of ['{fd}<<< text', '(:)']) test('redirection-only scope markers are validated: ' + source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), checked = 0;
  try {
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      const index = saved.frames.findIndex(frame => frame.kind === 'subshell');
      if (index >= 0) for (const redirectionOnly of source.startsWith('{') ? [undefined, false, 1, 'true'] : [true]) {
        const forged = structuredClone(saved); Object.assign(forged.frames[index]!, { redirectionOnly });
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i); checked++;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});

test('redirection-only scopes retain the cumulative command budget across restore', async () => {
  const source = '{fd}<<< one; {fd}<<< two';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, limits: { maxCommands: 1 } });
  try {
    let completed = false;
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxCommands: 100 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'after-command') { completed = true; break; }
    }
    assert.ok(completed);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.commands, 1); assert.equal(saved.limits.maxCommands, 1);
    await assert.rejects(execution.run(), /Command limit/);
  } finally { await fs.destroy(); }
});
