import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type FileBinding } from './index.js';

for (const suppliedMap of [false, true]) {
  test(`failed construction leaves borrowed stdin available to its caller, suppliedMap=${suppliedMap}`, async () => {
    const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), files = new Map<string, FileBinding>();
    await writeFuseFile(fs, '/input', new TextEncoder().encode('retained\n'));
    const file = await openFuseFile(fs, '/input', { flag: 'r' });
    let releases = 0;
    const stdin: FileBinding = { fs, file: { ...file, release: async () => { releases++; await file.release(); } } };
    try {
      assert.throws(() => new DurableExecution(':', {
        fs, commands, stdin, ...(suppliedMap ? { files } : {}),
        env: { SECONDS: '1' }, limits: { maxPatternSteps: 0 },
      }), /Pattern work limit exceeded/);
      assert.equal(files.size, 0); assert.equal(releases, 0);
      let execution = new DurableExecution('read value', { fs, commands, stdin, files });
      for (let count = 0; count < 40 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore('read value', execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      assert.equal(execution.result.exitCode, 0);
      assert.equal(JSON.parse(execution.snapshot()).variables.value, 'retained');
      assert.equal(files.size, 0); assert.equal(releases, 1);
    } finally { if (releases === 0) await stdin.file.release(); await fs.destroy(); }
  });
}
