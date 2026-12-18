import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirFusePath, readFuseDirectory } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem, gitCommands, Shell } from '../../src/index.js';

test('bundled Git rejects directories beyond maxDepth before filesystem publication', async (t) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const shell = new Shell({ fs, cwd: '/repo' }).use(gitCommands({ limits: { maxDepth: 2 } }));
  try {
    await shell.exec('');
    assert.ok(fs.mkdir);
    const mkdir = t.mock.method(fs as Required<Pick<typeof fs, 'mkdir'>>, 'mkdir');
    const result = await shell.exec('git init');
    assert.equal(result.exitCode, 128, result.stderr);
    assert.equal(result.stderr, 'fatal: Git output filesystem depth limit exceeded\n');
    assert.equal(mkdir.mock.callCount(), 0);
    assert.deepEqual(await readFuseDirectory(fs, '/repo'), []);
  } finally {
    await shell.dispose();
  }
});
