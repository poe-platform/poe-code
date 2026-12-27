import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('physical options stay isolated in streaming pipeline stages', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/real/leaf', { recursive: true }); await symlinkFusePath(fs, '/real/leaf', '/link');
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { await context.stdout.write(new TextEncoder().encode(context.cwd + '\n')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'set -P; { set +P; cd /link; emit; } | copy; cd /link; emit';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '/link\n/real/leaf\n');
  } finally { await fs.destroy(); }
});

test('a signal changes physical mode before a pending directory command without replaying set', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  await mkdirFusePath(fs, '/real/leaf', { recursive: true }); await symlinkFusePath(fs, '/real/leaf', '/link');
  const source = "trap 'set +P' USR1; set -P; cd /link";
  let execution = new DurableExecution(source, { fs, commands }), delivered = false;
  try {
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-dispatch' && event.args[0] === 'cd') { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(delivered);
    assert.equal(JSON.parse(execution.snapshot()).cwd, '/link');
    assert.equal(JSON.parse(execution.snapshot()).physical, false);
  } finally { await fs.destroy(); }
});

test('physical mode is validated in the root, child task and saved child environment', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const source of ['set -P; :', 'set -P; (:)', 'set -P; : | :']) {
      const execution = new DurableExecution(source, { fs, commands }); let snapshot = '';
      for (let count = 0; count < 100; count++) {
        const event = await execution.step();
        if (source.endsWith('| :') ? Object.keys(JSON.parse(execution.snapshot()).tasks).length > 0 : source.endsWith('(:)') ? event.kind === 'subshell-enter' : event.kind === 'after-command') { snapshot = execution.snapshot(); break; }
      }
      assert.ok(snapshot);
      const state = JSON.parse(snapshot); state.physical = 'true';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      const saved = JSON.parse(snapshot);
      if (source.endsWith('| :')) {
        const task = Object.values(saved.tasks)[0] as { physical: unknown }; assert.ok(task); task.physical = 1;
      } else if (source.endsWith('(:)')) {
        const frame = saved.frames.find((frame: { kind: string }) => frame.kind === 'subshell'); frame.saved.physical = null;
      } else delete saved.physical;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
      assert.equal((await DurableExecution.restore(source, snapshot, { fs, commands }).run()).exitCode, 0);
    }
  } finally { await fs.destroy(); }
});
