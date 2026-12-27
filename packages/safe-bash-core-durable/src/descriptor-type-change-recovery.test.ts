import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

test('descriptor arithmetic recovery requires its selected indexed type', async () => {
  const source = 'i=0; arr=(old); : {arr[i++]}<<< text';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind !== 'before-arithmetic-assignment' || event.name !== 'i') continue;
      const snapshot = execution.snapshot();
      assert.equal(JSON.parse(snapshot).frames.at(-1).arrayKind, 'indexed');
      for (const arrayKind of [null, 'associative']) {
        const saved = JSON.parse(snapshot); saved.frames.at(-1).arrayKind = arrayKind;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
      }
      await execution.run(); assert.equal(execution.result.exitCode, 0); return;
    }
    assert.fail('missing arithmetic write boundary');
  } finally { await fs.destroy(); }
});

for (const scope of ['root', 'pipeline', 'background', 'subshell']) test(`descriptor type conflicts release retained files under errexit in ${scope}`, async () => {
  const body = `trap 'unset arr; arr=(signal)' USR1; declare -A arr=([old]=old); : {arr[slot]}>out`;
  const source = `set -e; ${scope === 'pipeline' ? `{ ${body}; } | :` : scope === 'background' ? `{ ${body}; } & wait "$!"` : scope === 'subshell' ? `(${body})` : body}; printf after`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-assignment' && event.key === 'slot' && event.value === '10') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained'));
        execution.deliverSignal('USR1'); interrupted = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, scope === 'pipeline' ? 0 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), scope === 'pipeline' ? 'after' : '');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'arr[slot]: cannot convert indexed to associative array\narr[slot]: cannot assign fd to variable\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
    const saved = JSON.parse(execution.snapshot()); assert.deepEqual(saved.tasks, {}); assert.deepEqual(saved.pipes, {});
  } finally { await fs.destroy(); }
});

for (const target of ['arr[slot]', 'ref']) test(`a negated descriptor type conflict respects errexit through ${target}`, async () => {
  const source = `set -eE; trap 'printf ERR' ERR; trap '${target === 'ref' ? 'unset arr; declare -A arr=([slot]=signal)' : 'unset arr; arr=(signal)'}' USR1; ${target === 'ref' ? 'arr=(old)' : 'declare -A arr=([old]=old)'}; declare -n ref='arr[i++]'; i=0; ! : {${target}}<<< text; printf after`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && (target === 'ref' ? event.kind === 'before-arithmetic-assignment' && event.name === 'i' : event.kind === 'before-array-assignment' && event.value === '10')) { execution.deliverSignal('USR1'); interrupted = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted);
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'after');
  } finally { await fs.destroy(); }
});

for (const target of ['arr[i++]', 'ref']) test(`readonly protection keeps precedence over a descriptor type conflict through ${target}`, async () => {
  const source = `set -e; trap 'unset arr; declare -Ar arr=([slot]=signal)' USR1; declare -ai arr=(5); declare -n ref='arr[i++]'; i=0; ! : {${target}}<<< text; printf after`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-assignment' && event.name === 'i') { execution.deliverSignal('USR1'); interrupted = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.equal(execution.result.stdout.length, 0); assert.equal(new TextDecoder().decode(execution.result.stderr), 'arr: readonly variable\n');
    const saved = JSON.parse(execution.snapshot()); assert.equal(saved.fds['10'], undefined); assert.equal(saved.integers.includes('arr'), false);
  } finally { await fs.destroy(); }
});
