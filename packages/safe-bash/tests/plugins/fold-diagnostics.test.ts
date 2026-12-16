import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';
import { foldCommands } from '../../src/commands/fold/index.js';

for (const standalone of [false, true]) {
  test(`bundled ${standalone ? 'standalone' : 'family'} fold preserves diagnostics and input`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(agentCommands());
    if (standalone) shell.use(foldCommands({ replace: true }));
    t.after(() => shell.dispose());
    const input = new TextEncoder().encode('abc\n');
    await writeFuseFile(fs, '/input', input);
    assert.partialDeepStrictEqual(await shell.exec('LC_ALL=C fold --unknown /input'), {
      exitCode: 1, stdout: '',
      stderr: "fold: unrecognized option '--unknown'\nTry 'fold --help' for more information.\n",
    });
    assert.partialDeepStrictEqual(await shell.exec('LC_ALL=C.UTF-8 fold -w0 /input'), {
      exitCode: 1, stdout: '',
      stderr: 'fold: invalid number of columns: ‘0’: Numerical result out of range\n',
    });
    assert.partialDeepStrictEqual(await shell.exec('fold -w2 /input'), { exitCode: 0, stdout: 'ab\nc\n', stderr: '' });
    assert.deepEqual(await readFuseFile(fs, '/input'), input);
  });
}
