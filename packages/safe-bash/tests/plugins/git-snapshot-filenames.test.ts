import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem, gitCommands, Shell } from '../../src/index.js';

test('the bundled Git command preserves distinct UTF-8 snapshot filenames', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const shell = new Shell({ fs, cwd: '/repo' }).use(gitCommands({
    limits: { maxEntries: 128, maxBytes: 131072, maxDepth: 8 },
  }));
  try {
    const init = await shell.exec('git init');
    assert.equal(init.exitCode, 0, init.stderr);
    const files = new Map([
      ['name', 'ordinary'], ['\uFEFFname', 'leading U+FEFF'],
      ['café', 'UTF-8'], ['literal\\name', 'backslash'],
    ]);
    for (const [name, contents] of files) {
      await writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode(contents));
    }
    const add = await shell.exec('git add .');
    assert.equal(add.exitCode, 0, add.stderr);
    const listed = await shell.exec('git ls-files -z');
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.deepEqual(listed.stdout.split('\0').filter(Boolean).sort(), [...files.keys()].sort());
    for (const [name, contents] of files) {
      const shown = await shell.exec(`git show ':${name}'`);
      assert.equal(shown.exitCode, 0, shown.stderr);
      assert.equal(shown.stdout, contents);
    }
  } finally {
    await shell.dispose();
  }
});
