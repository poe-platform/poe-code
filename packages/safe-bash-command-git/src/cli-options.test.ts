import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git runtime parses init options and exposes blame porcelain', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const rejected = await run(['init', '--object-format=sha256']);
    assert.equal(rejected.exitCode, 128);
    assert.match(rejected.stderr, /unsupported object format/);
    assert.equal((await run(['init', '--unknown'])).exitCode, 129);
    assert.equal((await run(['init', '--initial-branch=topic', '--object-format=sha1'])).exitCode, 0);
    assert.equal((await run(['symbolic-ref', 'HEAD'])).stdout, 'refs/heads/topic\n');
    assert.match((await run(['help', 'blame'])).stdout, /--line-porcelain/);
    await run(['config', 'user.name', 'A User']);
    await run(['config', 'user.email', 'a@example.com']);
    await writeFuseFile(fs, '/repo/file', new TextEncoder().encode('alpha beta\n'));
    await run(['add', 'file']);
    assert.equal((await run(['commit', '-m', 'base'])).exitCode, 0);
    const oid = (await run(['rev-parse', 'HEAD'])).stdout.trim();
    await writeFuseFile(fs, '/repo/file', new TextEncoder().encode('alpha  beta\n'));
    const blame = await run(['blame', '-w', '--line-porcelain', 'file']);
    assert.equal(blame.exitCode, 0, blame.stderr);
    assert.ok(blame.stdout.startsWith(`${oid} 1 1 1\n`), blame.stdout);
    assert.match(blame.stdout, /author-mail <a@example.com>\n/);
    assert.ok(blame.stdout.endsWith('filename file\n\talpha  beta\n'));
    assert.equal((await run(['blame', '-l', 'HEAD', 'file'])).exitCode, 0);
  } finally {
    await fs.destroy();
  }
});
