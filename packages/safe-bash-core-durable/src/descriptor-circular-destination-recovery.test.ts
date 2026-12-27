import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const local of [false, true]) test(`circular descriptor recovery retains warning progress and discards reference attributes, local=${local}`, async () => {
  const body = (local ? `local -n fd='root[$(key)]'; : {fd}>out` : `: {root[$(key)]}>out`) + '; declare -p root; : {root[2]}>&-';
  const source = `declare -rxn root=other; declare -n other=root; ${local ? `f(){ ${body}; }; f` : body}`;
  const fs = createMemoryFuseFileSystem();
  let calls = 0, opened = false, selected = false;
  const commands = new CommandRegistry([{ name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 };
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
      if (!selected && event.kind === 'before-array-assignment' && event.name === 'root' && event.value === '10') {
        const saved = JSON.parse(execution.snapshot()); selected = true;
        assert.equal(saved.frames.at(-1).descriptorCircular, 'warn');
        assert.equal(saved.variables.root, 'other'); assert.ok(saved.namerefs.includes('root'));
        assert.ok(saved.readonlyVariables.includes('root')); assert.ok(saved.exported.includes('root'));
        saved.frames.at(-1).descriptorCircular = 'invalid';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.ok(selected); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a root=([2]="10")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'warning: root: circular name reference\n'.repeat(local ? 2 : 3));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`a signal replacing a circular target keeps the new readonly binding, restore=${restore}`, async () => {
  const source = `declare -n root=other other=root; trap 'declare +n root; root=signal; readonly root' USR1; f(){ local -n fd='root[2]'; : {fd}>out; declare -p root; }; f`;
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
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -r root="signal"\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'warning: root: circular name reference\nwarning: root: circular name reference\nroot: readonly variable\nfd: cannot assign fd to variable\n');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
