import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

for (const associative of [false, true]) for (const mode of ['let', 'command', 'recursive']) for (const operator of ['++', '+=3']) test(`arithmetic write selection recovers each host evaluation: ${associative}, ${mode}, ${operator}`, async () => {
  const expression = `a[$(key)]${operator}`;
  const body = mode === 'let' ? `let '${expression}'` : mode === 'command' ? `(( ${expression} ))` : `x='${expression}'; ((x))`;
  const source = `${associative ? 'declare -A a=([0]=4 [1]=9)' : 'a=(4 9)'}; ${body}; printf '%s:%s' "\${a[0]}" "\${a[1]}"`;
  const fs = createMemoryFuseFileSystem(); let calls = 0, selections = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: async context => {
    await context.stdout.write(new TextEncoder().encode(String(calls++))); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-reference' && event.name === 'a') selections++;
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    const value = operator === '++' ? '5' : '7', repeated = associative && mode !== 'command';
    assert.equal(new TextDecoder().decode(execution.result.stdout), repeated ? `4:${value}` : `${value}:9`);
    assert.equal(calls, repeated ? 2 : 1); assert.equal(selections, associative ? 2 : 1);
  } finally { await fs.destroy(); }
});

for (const mode of ['let', 'command', 'recursive']) test(`arithmetic write selection retains its computed value through a signal: ${mode}`, async () => {
  const expression = 'a[$(key)]++';
  const body = mode === 'let' ? `let '${expression}'` : mode === 'command' ? `(( ${expression} ))` : `x='${expression}'; ((x))`;
  const source = `trap 'a[0]=100' USR1; declare -A a=([0]=4 [1]=9); ${body}; printf '%s:%s' "\${a[0]}" "\${a[1]}"`;
  const fs = createMemoryFuseFileSystem(); let calls = 0, selections = 0;
  const commands = new CommandRegistry([createPrintfCommand(), { name: 'key', execute: async context => {
    await context.stdout.write(new TextEncoder().encode(String(calls++))); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-arithmetic-reference' && event.name === 'a' && ++selections === 2) execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(execution.result.stderr.length, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), mode === 'command' ? '5:9' : '100:5');
    assert.equal(calls, mode === 'command' ? 1 : 2); assert.equal(selections, 2);
  } finally { await fs.destroy(); }
});
