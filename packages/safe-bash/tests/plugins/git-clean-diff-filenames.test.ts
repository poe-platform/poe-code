import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem, gitCommands, Shell } from '../../src/index.js';

test('bundled Git diff checks the tracked U+FEFF filename instead of an untracked decoy', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const shell = new Shell({ fs, cwd: '/repo' }).use(gitCommands());
  try {
    assert.equal((await shell.exec('git init')).exitCode, 0);
    await writeFuseFile(fs, '/repo/\uFEFFtracked', new TextEncoder().encode('original'));
    const added = await shell.exec("git add -- '\uFEFFtracked'");
    assert.equal(added.exitCode, 0, added.stderr);
    await writeFuseFile(fs, '/repo/tracked', new TextEncoder().encode('original'));
    await writeFuseFile(fs, '/repo/\uFEFFtracked', new TextEncoder().encode('changed'));
    const changed = await shell.exec('git diff --exit-code');
    assert.equal(changed.exitCode, 1, changed.stderr);
    assert.ok(changed.stdout.includes('tracked'), changed.stdout);
    await writeFuseFile(fs, '/repo/\uFEFFtracked', new TextEncoder().encode('original'));
    const clean = await shell.exec('git diff --exit-code');
    assert.equal(clean.exitCode, 0, clean.stderr);
    assert.equal(clean.stdout, '');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
