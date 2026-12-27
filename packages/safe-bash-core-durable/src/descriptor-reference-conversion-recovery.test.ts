import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const local of [false, true]) test(`descriptor reference recovery retains conversion, file and host outcome, local=${local}`, async () => {
  const body = `${local ? 'local' : 'declare'} -n fd='root[$(key)]'; : {fd}>out; declare -p arr root fd; : {${local ? 'arr' : 'root'}[0]}>&-`;
  const source = `declare -ai arr=(5); declare -n root=arr; ${local ? `f(){ ${body}; }; f` : body}`;
  const fs = createMemoryFuseFileSystem();
  let calls = 0, opened = false, selected = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: async context => {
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
      if (event.kind === 'before-arithmetic-reference' && event.name === 'root') {
        const saved = JSON.parse(execution.snapshot()); selected = true;
        if (local) {
          assert.equal(saved.frames.at(-1).descriptorReference, 'root[$(key)]');
          for (const replacement of [undefined, 'arr[$(key)]', 4]) {
            const changed = structuredClone(saved); changed.frames.at(-1).descriptorReference = replacement;
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
          }
          saved.frames.at(-1).descriptorInteger = true;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
        } else {
          assert.equal(saved.namerefs.includes('root'), false);
          assert.deepEqual(saved.variables.root, { kind: 'unset' });
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.ok(selected); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stderr), local ? '' : 'warning: root: removing nameref attribute\n');
    assert.equal(new TextDecoder().decode(execution.result.stdout), local
      ? 'declare -ai arr=([0]="10")\ndeclare -n root="arr"\ndeclare -n fd="root[\\$(key)]"\n'
      : 'declare -ai arr=([0]="5")\ndeclare -a root=([0]="10")\ndeclare -n fd="root[\\$(key)]"\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`local descriptor reference keeps its selected target through a signal, restore=${restore}`, async () => {
  const source = `arr=(old); other=(untouched); declare -n root=arr; trap 'declare -gn root=other' USR1; f(){ local -n fd='root[0]'; : {fd}<<< text; declare -p arr other root; }; f`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-assignment' && event.name === 'root' && event.value === '10') {
        execution.deliverSignal('USR1'); interrupted = true;
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a arr=([0]="10")\ndeclare -a other=([0]="untouched")\ndeclare -n root="other"\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`local descriptor reference rejects a replacement array type and releases its file, restore=${restore}`, async () => {
  const source = `arr=(old); declare -n root=arr; trap 'unset arr; declare -gA arr=([slot]=signal)' USR1; f(){ local -n fd='root[0]'; : {fd}>out; declare -p arr root; }; f`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-array-assignment' && event.name === 'root' && event.value === '10') {
        execution.deliverSignal('USR1'); interrupted = true;
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -A arr=([slot]="signal" )\ndeclare -n root="arr"\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'root[0]: cannot convert associative to indexed array\nfd: cannot assign fd to variable\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
