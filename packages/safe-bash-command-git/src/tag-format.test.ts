import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine renders annotated and lightweight tag formats', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    for (const args of [
      ['init', '-b', 'main'],
      ['config', 'user.name', 'Audit User'],
      ['config', 'user.email', 'audit@example.invalid'],
      ['commit', '--allow-empty', '-m', 'Commit subject'],
      ['tag', 'light'],
      ['tag', '-a', 'v1', '-m', 'Version one\n\nDetails line one\nDetails line two'],
    ]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const commit = new TextDecoder().decode(await readFuseFile(fs, '/repo/.git/refs/tags/light')).trim();
    const tag = new TextDecoder().decode(await readFuseFile(fs, '/repo/.git/refs/tags/v1')).trim();
    // Expected fields follow recorded native Git output. No native process is needed.
    for (const [format, expected] of [
      ['%(refname:short)|%(objecttype)|%(*objecttype)', 'light|commit|\nv1|tag|commit\n'],
      ['%(refname)|%(objectname)|%(*objectname)', `refs/tags/light|${commit}|\nrefs/tags/v1|${tag}|${commit}\n`],
      ['%(refname:short)|%(contents:subject)', 'light|Commit subject\nv1|Version one\n'],
      ['%(refname:short)|%(taggername)|%(taggeremail)', 'light||\nv1|Audit User|<audit@example.invalid>\n'],
      ['%(refname:short)%00%(contents)%00', 'light\0Commit subject\n\0\nv1\0Version one\n\nDetails line one\nDetails line two\n\0\n'],
    ]) {
      const result = await run(['tag', '-l', `--format=${format}`]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, expected, format);
    }
    assert.equal((await run(['tag', '-l'])).stdout, 'light\nv1\n');
    assert.equal((await run(['tag', '-l', 'v*'])).stdout, 'v1\n');
    assert.equal((await run(['tag', '-l', '--format=%(unsupported)', 'absent*'])).exitCode, 128);
    const created = await run(['tag', '--format', '%(subject)', 'new-tag']);
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout, '');
    assert.equal((await run(['tag', '-l', 'new-tag'])).stdout, 'new-tag\n');
  } finally {
    await fs.destroy();
  }
});
