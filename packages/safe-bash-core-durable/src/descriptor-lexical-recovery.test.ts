import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const [operand, args] of [
  ['{arr[$(key) + 1]}', ['{arr[2', '+', '1]}']],
  ['{arr[$(key)}', ['{arr[2}']],
  ['{arr[$(key)\t+\t1]}', ['{arr[2', '+', '1]}']],
] as const) test(`ordinary descriptor-like words recover substitutions once: ${operand}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let keys = 0, captures = 0, marked = false;
  const commands = new CommandRegistry([
    { name: 'key', execute: async context => { keys++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 }; } },
    { name: 'capture', execute: context => { captures++; assert.deepEqual(context.args, args); return { exitCode: 0 }; } },
  ]);
  const source = `arr=(old); capture ${operand}>out; declare -p arr`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      assert.notEqual(event.kind, 'before-descriptor-variable');
      if (!marked && event.kind === 'before-invocation' && event.offset === source.indexOf('capture')) {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); marked = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -a arr=([0]="old")\n');
    assert.equal(execution.result.stderr.length, 0);
    assert.equal(keys, 1); assert.equal(captures, 1); assert.ok(marked);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained');
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
