import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem, gitCommands, Shell } from '../../src/index.js';

test('bundled Git preserves rejecting hooks outside the repository', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  await mkdirFusePath(fs, '/hooks');
  const shell = new Shell({ fs, cwd: '/repo' }).use(gitCommands());
  try {
    for (const command of ['git init -b main', 'git commit --allow-empty -m base', 'git config core.hooksPath /hooks']) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    await writeFuseFile(fs, '/repo/staged', new TextEncoder().encode('staged\n'));
    assert.equal((await shell.exec('git add staged')).exitCode, 0);
    await writeFuseFile(fs, '/hooks/pre-commit', new TextEncoder().encode('#!/bin/sh\nexit 1\n'), { mode: 0o755 });
    const head = await readFuseFile(fs, '/repo/.git/refs/heads/main');
    const index = await readFuseFile(fs, '/repo/.git/index');
    const result = await shell.exec('git commit -m rejected');
    assert.equal(result.exitCode, 1, result.stderr);
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/refs/heads/main'), head);
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
