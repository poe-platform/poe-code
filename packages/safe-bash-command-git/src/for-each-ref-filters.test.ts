import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine applies object and ancestry filters before the count limit', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    for (const args of [
      ['init', '-b', 'main'],
      ['config', 'user.name', 'Audit User'],
      ['config', 'user.email', 'audit@example.invalid'],
      ['commit', '--allow-empty', '-m', 'Root'],
      ['branch', 'old'],
      ['tag', 'base'],
      ['commit', '--allow-empty', '-m', 'Tip'],
      ['tag', 'light'],
      ['tag', '-a', 'release', '-m', 'Release'],
    ]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const paths = ['HEAD', 'refs/heads/main', 'refs/heads/old', 'refs/tags/release'];
    const before = await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`)));
    // Recorded native Git results for this two-commit graph and its refs.
    const cases: [string[], string][] = [
      [['--points-at=HEAD'], 'main\nlight\nrelease\n'],
      [['--points-at', 'release'], 'release\n'],
      [['--contains=HEAD'], 'main\nlight\nrelease\n'],
      [['--no-contains=HEAD'], 'old\nbase\n'],
      [['--merged=HEAD~1'], 'old\nbase\n'],
      [['--no-merged=HEAD~1'], 'main\nlight\nrelease\n'],
      [['--no-merged=HEAD'], ''],
      [['--merged=HEAD~1', '--contains=HEAD'], ''],
      [['--contains=HEAD', '--sort=-refname', '--count=1', 'refs/tags/*'], 'release\n'],
      [['--count=2'], 'main\nold\n'],
      [['--merged=HEAD'], 'main\nold\nbase\nlight\nrelease\n'],
    ];
    for (const [args, expected] of cases) {
      const result = await run(['for-each-ref', '--format=%(refname:short)', ...args]);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ''], args.join(' '));
    }
    assert.deepEqual(await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`))), before);
  } finally {
    await fs.destroy();
  }
});
