import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('a rejected indexed descriptor target stays rejected when a signal replaces its array type', async () => {
  const source = `trap 'unset arr; declare -A arr; arr[-1]=signal' USR1; : {arr[-1]}<<< text; printf 'status:%s|' "$?"; declare -p arr`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-assignment' && event.key === '-1') { interrupted = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -A arr=([-1]="signal" )\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'arr[-1]: bad array subscript\narr[-1]: cannot assign fd to variable\n');
    assert.equal(JSON.parse(execution.snapshot()).fds['10'], undefined);
  } finally { await fs.destroy(); }
});

for (const scope of ['root', 'pipeline', 'background']) test('fatal direct descriptor errors release files after recovery in ' + scope, async () => {
  const body = '! : {arr[-1]}>out';
  const source = `set -eE; trap 'printf ERR' ERR; ${scope === 'pipeline' ? `${body} | :` : scope === 'background' ? `${body} & wait "$!"` : body}; printf after`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), marked = false;
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!marked && event.kind === 'before-array-assignment' && event.key === '-1') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); marked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(marked); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, scope === 'pipeline' ? 0 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), scope === 'background' ? 'ERR' : scope === 'pipeline' ? 'after' : '');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'arr[-1]: bad array subscript\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.fds['10'], undefined); assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {});
  } finally { await fs.destroy(); }
});
