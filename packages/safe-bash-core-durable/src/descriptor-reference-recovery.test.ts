import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('rejected descriptor publication retains its failure after a signal changes the array', async () => {
  const source = `trap 'arr=(signal)' USR1; declare -n fd='arr[-1]'; : {fd}<<< text; printf 'status:%s|' "$?"; declare -p arr`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-error') {
        const saved = JSON.parse(execution.snapshot()); saved.frames.at(-1).unreadable = false;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
        interrupted = true; execution.deliverSignal('USR1');
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -a arr=([0]="signal")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'arr[-1]: bad array subscript\nfd: cannot assign fd to variable\n');
    assert.equal(JSON.parse(execution.snapshot()).fds['10'], undefined);
  } finally { await fs.destroy(); }
});

test('descriptor publication survives a signal closing the opened descriptor', async () => {
  const source = `trap 'exec 10<&-' USR1; declare -n fd=target; : {fd}<<< text; printf 'status:%s,fd:%s|' "$?" "$target"`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-descriptor-variable') { interrupted = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:0,fd:10|');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

test('descriptor reference recovery neither reopens the file nor replays its host key', async () => {
  const source = `declare -A arr; declare -n fd='arr[$(key)]'; : {fd}>out; : {fd}>&-`;
  const fs = createMemoryFuseFileSystem();
  let calls = 0, opened = false;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('slot')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!opened && event.kind === 'before-descriptor-variable') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained'));
        const saved = JSON.parse(execution.snapshot()); saved.frames.at(-1).fd = 11;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
        opened = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.equal(execution.executionState, 'finished');
    assert.equal(calls, 2); // Opening and closing each evaluate the nameref once.
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
