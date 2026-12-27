import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('descriptor subscript recovery retains its integer attribute, opened file and completed host call', async () => {
  const source = `declare -ai fd=(5); : {fd[$(key)]}>out; declare -p fd; : {fd[0]}>&-`;
  const fs = createMemoryFuseFileSystem();
  let calls = 0, opened = false, suspended = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), saved = JSON.parse(execution.snapshot());
      if (!opened && event.kind === 'before-descriptor-variable') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); opened = true;
        saved.frames.at(-1).descriptorInteger = true;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
      }
      if (event.kind === 'before-array-assignment' && event.name === 'fd' && event.value === '10') {
        assert.equal(saved.integers.includes('fd'), false);
        assert.equal(saved.frames.at(-1).descriptorInteger, true); suspended = true;
        saved.frames.at(-1).descriptorInteger = 'true';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.ok(suspended); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -ai fd=([0]="10")\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const readonly of [false, true]) test(`descriptor integer restoration survives a signal, readonly=${readonly}`, async () => {
  const source = `trap 'declare -p fd >&2; ${readonly ? 'readonly fd' : 'declare +i fd'}' USR1; declare -ai fd=(5); : {fd[0]}<<< text; declare -p fd`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-assignment' && event.name === 'fd' && event.value === '10') { execution.deliverSignal('USR1'); interrupted = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), readonly ? 'declare -air fd=([0]="5")\n' : 'declare -ai fd=([0]="10")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'declare -a fd=([0]="5")\n' + (readonly ? 'fd: readonly variable\nfd[0]: cannot assign fd to variable\n' : ''));
  } finally { await fs.destroy(); }
});
