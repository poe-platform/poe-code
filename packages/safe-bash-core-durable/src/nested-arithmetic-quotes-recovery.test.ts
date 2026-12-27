import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const associative of [false, true]) for (const mode of ['expansion', 'let', 'direct', 'global', 'local']) test(`nested arithmetic host recovery: ${mode}, associative=${associative}`, async () => {
  const expression = 'nested[$(key)]';
  const body = mode === 'expansion' ? `printf '%s' "$(( ${expression} ))"`
    : mode === 'let' ? `let 'value=${expression}'; printf '%s' "$value"`
      : mode === 'direct' ? `arr=(old); : {arr[${expression}]}>out; declare -p arr`
        : `arr=(old); ${mode === 'local' ? `f(){ local -n fd='arr[${expression}]'; : {fd}>out; declare -p arr; }; f` : `declare -n fd='arr[${expression}]'; : {fd}>out; declare -p arr`}`;
  const source = `${associative ? 'declare -A nested=([slot]=3)' : 'nested=(1 2 3)'}; ${body}`;
  const fs = createMemoryFuseFileSystem();
  let calls = 0, marked = false, selected = false;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: async context => {
    calls++; await context.stdout.write(new TextEncoder().encode(associative ? 'slot' : '2')); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!marked && event.kind === 'before-descriptor-variable') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); marked = true;
      }
      if (!selected && event.kind === 'before-arithmetic-reference' && event.name === 'nested') {
        selected = true;
        const saved = JSON.parse(execution.snapshot());
        const index = saved.frames.findLastIndex((frame: { kind: string }) => frame.kind === 'arithmetic-reference');
        assert.ok(index >= 0); assert.equal(saved.frames[index].arrayKind, associative ? 'associative' : 'indexed');
        const changed = structuredClone(saved); changed.frames[index].arrayKind = null;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(changed), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations }), /snapshot/i);
        const unit = saved.sources.find((entry: { script: number }) => entry.script === saved.frames[index].reference);
        assert.equal(unit.indexed, associative ? undefined : true);
        const forged = structuredClone(saved);
        forged.sources.find((entry: { script: number }) => entry.script === unit.script).indexed = associative ? true : undefined;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations }), /snapshot/i);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(calls, 1); assert.ok(selected); assert.equal(execution.result.stderr.length, 0);
    const descriptor = mode !== 'expansion' && mode !== 'let';
    assert.equal(new TextDecoder().decode(execution.result.stdout), descriptor ? 'declare -a arr=([0]="old" [3]="10")\n' : '3');
    assert.equal(marked, descriptor);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), descriptor ? 'retained' : 'old');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

for (const associative of [false, true]) test(`nested arithmetic retains its selected parsing mode across a signal: associative=${associative}`, async () => {
  const source = `trap '${associative ? 'unset nested; nested=(1 2 7)' : 'unset nested; declare -A nested=([2]=7)'}' USR1; ${associative ? 'declare -A nested=([2]=3)' : 'nested=(1 2 3)'}; printf '%s' "$(( nested['2'] ))"`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(source, { fs, commands }), interrupted = false;
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!interrupted && event.kind === 'before-arithmetic-reference' && event.name === 'nested') {
        execution.deliverSignal('USR1'); interrupted = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.ok(interrupted);
    assert.equal(execution.result.exitCode, associative ? 0 : 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), associative ? '7' : '');
    assert.equal(new TextDecoder().decode(execution.result.stderr), associative ? '' : "'2': syntax error: operand expected (error token is \"'2'\")\n");
    assert.equal(JSON.parse(execution.snapshot()).variables.nested.kind, associative ? 'indexed' : 'associative');
  } finally { await fs.destroy(); }
});
