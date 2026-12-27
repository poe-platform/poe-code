import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const mode of ['direct', 'global', 'local']) for (const associative of [false, true]) test(`descriptor parsing mode survives host recovery: ${mode}, associative=${associative}`, async () => {
  const reference = associative ? 'arr[$(key)]' : "arr['$(key)']";
  const quoted = "'" + reference.replaceAll("'", "'\\''") + "'";
  const body = mode === 'direct' ? `: {${reference}}>out; declare -p arr`
    : `${mode === 'local' ? 'local' : 'declare'} -n fd=${quoted}; : {fd}>out; declare -p arr`;
  const source = `${associative ? 'declare -A arr=([slot]=old)' : 'arr=(old)'}; ${mode === 'local' ? `f(){ ${body}; }; f` : body}`;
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
      if (!selected && event.kind === 'before-dispatch' && event.args[0] === 'key') {
        const saved = JSON.parse(execution.snapshot()); selected = true;
        const index = saved.frames.findIndex((frame: { kind: string }) => frame.kind === 'descriptor-target' || frame.kind === 'binding-reference');
        assert.ok(index >= 0); assert.equal(saved.frames[index].phase, 'subscript');
        assert.equal(saved.frames[index].arrayKind, associative ? 'associative' : 'indexed');
        const changed = structuredClone(saved); changed.frames[index].arrayKind = null;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
        if (!associative) {
          const unit = saved.sources.find((entry: { script: number }) => entry.script === saved.frames[index].reference);
          assert.equal(unit.indexed, true);
          for (const indexed of [undefined, false, 'true']) {
            const changed = structuredClone(saved);
            changed.sources.find((entry: { script: number }) => entry.script === unit.script).indexed = indexed;
            assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i);
          }
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.ok(selected); assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, associative ? 0 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stderr), associative ? '' : "'0': syntax error: operand expected (error token is \"'0'\")\n");
    assert.equal(new TextDecoder().decode(execution.result.stdout), associative ? 'declare -A arr=([slot]="old" [0]="10" )\n' : '');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const mode of ['direct', 'global', 'local']) for (const associative of [false, true]) test(`descriptor expansion keeps its selected type across a signal: ${mode}, associative=${associative}`, async () => {
  const reference = 'arr["${key:-0}"]';
  const body = mode === 'direct' ? `: {${reference}}>out; declare -p arr`
    : `${mode === 'local' ? 'local' : 'declare'} -n fd='${reference}'; : {fd}>out; declare -p arr`;
  const source = `trap '${associative ? 'unset arr; arr=(signal)' : 'unset arr; declare -gA arr=([slot]=signal)'}' USR1; ${associative ? 'declare -A arr=([old]=old)' : 'arr=(old)'}; ${mode === 'local' ? `f(){ ${body}; }; f` : body}`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'parameter-enter' && event.name === 'key') { execution.deliverSignal('USR1'); interrupted = true; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(interrupted); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), associative ? 'declare -a arr=([0]="signal")\n' : 'declare -A arr=([slot]="signal" )\n');
    assert.ok(new TextDecoder().decode(execution.result.stderr).includes(associative ? 'cannot convert indexed to associative array' : 'cannot convert associative to indexed array'));
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('a descriptor checkpoint cannot select indexed parsing before binding its target', async () => {
  const source = 'arr=(old); : {arr[0]}<<< text';
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      if (event.kind !== 'before-descriptor-variable') continue;
      const saved = JSON.parse(execution.snapshot()), frame = saved.frames.at(-1);
      assert.equal(frame.phase, 'expand');
      saved.sources.find((entry: { script: number }) => entry.script === frame.reference).indexed = true;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(saved), { fs, commands }), /snapshot/i);
      await execution.run(); return;
    }
    assert.fail('missing descriptor boundary');
  } finally { await fs.destroy(); }
});
