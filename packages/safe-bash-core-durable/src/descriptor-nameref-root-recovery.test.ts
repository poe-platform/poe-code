import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('direct descriptor recovery retains a resolved name reference and its file effect', async () => {
  const source = `declare -ai arr=(5); declare -n ref=arr; : {ref[$(key)]}>out; declare -p arr ref; : {ref[0]}>&-`;
  const fs = createMemoryFuseFileSystem();
  let calls = 0, opened = false, selected = false;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('0')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!opened && event.kind === 'before-descriptor-variable') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); opened = true;
      }
      if (event.kind === 'before-array-assignment' && event.name === 'ref' && event.value === '10') {
        selected = true;
        const saved = JSON.parse(execution.snapshot());
        assert.equal(saved.frames.at(-1).binding.name, 'arr'); assert.equal(saved.integers.includes('arr'), false);
        saved.frames.at(-1).binding.reference = saved.frames.at(-1).reference;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.ok(selected); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -ai arr=([0]="10")\ndeclare -n ref="arr"\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const readonly of [false, true]) test(`direct descriptor keeps its selected target when a signal retargets the reference, readonly=${readonly}`, async () => {
  const source = `trap 'declare -n ref=other; ${readonly ? 'readonly arr' : ':'}' USR1; declare -ai arr=(5); other=(7); declare -n ref=arr; : {ref[0]}<<< text; declare -p arr other ref`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-assignment' && event.name === 'ref' && event.value === '10') { execution.deliverSignal('USR1'); interrupted = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), (readonly ? 'declare -air arr=([0]="5")\n' : 'declare -ai arr=([0]="10")\n') + 'declare -a other=([0]="7")\ndeclare -n ref="other"\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), readonly ? 'ref: readonly variable\nref[0]: cannot assign fd to variable\n' : '');
  } finally { await fs.destroy(); }
});

test('an invalid referenced descriptor root retains its selected diagnostic across a signal', async () => {
  const source = `trap 'declare -n ref=other' USR1; declare -n ref='arr[1]'; : {ref[0]}<<< text; declare -p ref`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-assignment' && event.name === 'ref') {
        const saved = JSON.parse(execution.snapshot()); assert.equal(saved.frames.at(-1).descriptorError, 'arr[1]');
        saved.frames.at(-1).descriptorError = 'valid';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
        execution.deliverSignal('USR1'); interrupted = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -n ref="other"\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), ":: `arr[1]': not a valid identifier\nref[0]: cannot assign fd to variable\n");
    assert.equal(JSON.parse(execution.snapshot()).fds['10'], undefined);
  } finally { await fs.destroy(); }
});
