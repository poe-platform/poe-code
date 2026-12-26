import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine renders full ref contents and hexadecimal separators', async () => {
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
      ['tag', '-a', 'literal', '-m', 'Literal %00 %(refname)\n\nBody %% %(contents:subject)'],
    ]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const paths = ['HEAD', 'refs/heads/main', 'refs/tags/v1', 'refs/tags/light'];
    const before = await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`)));
    // Recorded native Git output, including annotation and record newlines.
    const cases: [string[], string][] = [
      [['for-each-ref', 'refs/tags/v1', '--format=%(contents)%00'],
        'Version one\n\nDetails line one\nDetails line two\n\0\n'],
      [['for-each-ref', 'refs/tags/v1', '--format=%(contents:subject)'], 'Version one\n'],
      [['tag', '-l', 'v1', '--format=%(contents)%00'],
        'Version one\n\nDetails line one\nDetails line two\n\0\n'],
      [['for-each-ref', 'refs/tags/light', '--format=%(contents)%00'], 'Commit subject\n\0\n'],
      [['for-each-ref', 'refs/heads/main', '--format=%(refname:short)%09%(contents)%0A%%'],
        'main\tCommit subject\n\n%\n'],
      [['for-each-ref', 'refs/tags/literal', '--format=%(contents)%00'],
        'Literal %00 %(refname)\n\nBody %% %(contents:subject)\n\0\n'],
    ];
    for (const [args, expected] of cases) {
      const result = await run(args);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ''], args.join(' '));
    }
    assert.deepEqual(await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`))), before);
  } finally {
    await fs.destroy();
  }
});
