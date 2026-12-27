import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('a scalar descriptor pauses before publishing its variable', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), reached = Promise.withResolvers<void>();
  const execution = new DurableExecution(': {fd}>out; : {fd}>&-', { fs, commands });
  const running = execution.run({ onBoundary: event => { if (event.kind === 'before-descriptor-variable') { reached.resolve(); return 'pause'; } } });
  running.catch(error => reached.reject(error));
  try {
    await reached.promise; await execution.pause();
    const saved = JSON.parse(execution.snapshot());
    assert.equal(saved.variables.fd, undefined); assert.ok(saved.fds['10']);
    assert.equal((await readFuseFile(fs, '/out')).length, 0);
    execution.resume(); await running;
    assert.equal(JSON.parse(execution.snapshot()).variables.fd, '10'); assert.equal(execution.result.exitCode, 0);
    assert.equal(execution.files.size, 0);
  } finally { if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

for (const scope of ['root', 'pipeline', 'background']) test('readonly descriptor failure retains opened-file cleanup in ' + scope, async () => {
  const body = '! : {fd}>out';
  const source = `set -eE; trap 'printf ERR' ERR; readonly fd=old; ${scope === 'pipeline' ? `${body} | :` : scope === 'background' ? `${body} & wait "$!"` : body}; printf after`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), marked = false;
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!marked && event.kind === 'before-descriptor-variable') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); marked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(marked); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, scope === 'pipeline' ? 0 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), scope === 'background' ? 'ERR' : scope === 'pipeline' ? 'after' : '');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'fd: readonly variable\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.fds['10'], undefined); assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {});
  } finally { await fs.destroy(); }
});

test('descriptor publication observes readonly protection installed by a signal at its boundary', async () => {
  const source = `trap 'readonly fd=protected' USR1; : {fd}<<< text; printf 'status:%s,value:%s' "$?" "$fd"`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-descriptor-variable') { execution.deliverSignal('USR1'); interrupted = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1,value:protected');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'fd: readonly variable\nfd: cannot assign fd to variable\n');
    assert.equal(JSON.parse(execution.snapshot()).fds['10'], undefined);
  } finally { await fs.destroy(); }
});
