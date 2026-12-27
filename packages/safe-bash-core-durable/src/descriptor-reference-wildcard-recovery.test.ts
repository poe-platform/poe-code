import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';

for (const context of ['root', 'pipeline', 'background', 'subshell']) test(`invalid descriptor member releases its opened file after restore: ${context}`, async () => {
  const body = `declare -A arr=([slot]=old); f(){ local -n fd='arr[@]'; ! : {fd}>out; declare -p arr; }; f`;
  const source = context === 'root' ? body : context === 'pipeline' ? `: | { ${body}; }` : context === 'background' ? `{ ${body}; } & wait` : `(${body})`;
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } }), opened = false;
  try {
    await writeFuseFile(fs, '/out', new TextEncoder().encode('old'));
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!opened && event.kind === 'before-descriptor-variable') {
        assert.equal((await readFuseFile(fs, '/out')).length, 0);
        await writeFuseFile(fs, '/out', new TextEncoder().encode('retained')); opened = true;
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.ok(opened); assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'declare -A arr=([slot]="old" )\n');
    assert.equal(new TextDecoder().decode(execution.result.stderr), 'arr[@]: bad array subscript\nfd: cannot assign fd to variable\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'retained'); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});
