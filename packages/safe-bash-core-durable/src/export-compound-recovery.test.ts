import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

test('export snapshots validate the scalar array selection', async () => {
  const source = 'export -Aa x=value';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 60; count++) if ((await execution.step()).kind === 'before-declaration') break;
    const snapshot = execution.snapshot();
    assert.equal(JSON.parse(snapshot).frames.at(-1).arrayKind, 'associative');
    assert.equal(JSON.parse(snapshot).frames.at(-1).indexedSet, true);
    for (const arrayKind of [undefined, null, 'indexed', false]) {
      const saved = JSON.parse(snapshot); saved.frames.at(-1).arrayKind = arrayKind;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
    }
    for (const indexedSet of [undefined, false]) {
      const saved = JSON.parse(snapshot); saved.frames.at(-1).indexedSet = indexedSet;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    await execution.run();
    assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(JSON.parse(execution.snapshot()).variables.x, { kind: 'indexed', elements: [['0', 'value']] });
  } finally { await fs.destroy(); }
});

test('compound exports retain visible function scope', async () => {
  const source = 'f(){ export x=(one two); }; f; declare -p x';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), checked = false;
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!checked && event.kind === 'before-array-assignment' && event.name === 'x') {
        const snapshot = execution.snapshot();
        assert.equal(JSON.parse(snapshot).frames.at(-1).scope, 'visible');
        for (const scope of ['local', 'global', undefined]) {
          const saved = JSON.parse(snapshot); saved.frames.at(-1).scope = scope;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
        }
        checked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -ax x=([0]="one" [1]="two")\n');
  } finally { await fs.destroy(); }
});

for (const restore of [false, true]) test(`export array conversion observes a signal's binding, restore=${restore}`, async () => {
  const source = 'x=old; trap "unset x; x=(signal)" USR1; export -A x=value; printf "status:%s|" "$?"; declare -p x';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-declaration' && event.argument === 'x=value') {
        interrupted = true; execution.deliverSignal('USR1');
      }
      if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'status:1|declare -ax x=([0]="signal")\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'export: x: cannot convert indexed to associative array\n');
  } finally { await fs.destroy(); }
});
