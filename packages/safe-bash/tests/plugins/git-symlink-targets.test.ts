import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirFusePath, readFuseFile, readlinkFusePath, removeFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem, gitCommands, Shell } from '../../src/index.js';

test('bundled Git restores the exact leading U+FEFF symlink target', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const shell = new Shell({ fs, cwd: '/repo' }).use(gitCommands({
    limits: { maxEntries: 128, maxBytes: 131072, maxDepth: 8 },
  }));
  try {
    await writeFuseFile(fs, '/repo/target', Uint8Array.of(1));
    await writeFuseFile(fs, '/repo/\uFEFFtarget', Uint8Array.of(2));
    await symlinkFusePath(fs, '\uFEFFtarget', '/repo/link');
    const commit = await shell.exec('git init && git add . && git commit -m snapshot');
    assert.equal(commit.exitCode, 0, commit.stderr);
    for (const changed of [false, true]) {
      await removeFusePath(fs, '/repo/link');
      if (changed) await symlinkFusePath(fs, 'target', '/repo/link');
      const checkout = await shell.exec('git checkout -- link');
      assert.equal(checkout.exitCode, 0, checkout.stderr);
      assert.equal(await readlinkFusePath(fs, '/repo/link'), '\uFEFFtarget');
      assert.deepEqual(await readFuseFile(fs, '/repo/link'), Uint8Array.of(2));
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
