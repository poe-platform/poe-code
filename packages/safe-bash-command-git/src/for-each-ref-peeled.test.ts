import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine expands peeled ref fields and preserves original objects', async () => {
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
      ['tag', '-a', 'annotated', '-m', 'Tag subject'],
    ]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const paths = ['HEAD', 'refs/heads/main', 'refs/tags/annotated', 'refs/tags/light'];
    const before = await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`)));
    const commit = new TextDecoder().decode(before[1]).trim();
    const tag = new TextDecoder().decode(before[2]).trim();
    // Recorded native Git semantics: starred fields dereference annotated tags only.
    const cases: [string[], string][] = [
      [['--format=%(refname)|%(objecttype)|%(objectname)|%(*objectname)|%(*objecttype)'],
        `refs/heads/main|commit|${commit}||\nrefs/tags/annotated|tag|${tag}|${commit}|commit\nrefs/tags/light|commit|${commit}||\n`],
      [['refs/tags/annotated', '--format=%(*objectname)'], `${commit}\n`],
      [['--format=%(objectname)'], `${commit}\n${tag}\n${commit}\n`],
      [['--format=%(objecttype)'], 'commit\ntag\ncommit\n'],
    ];
    for (const [args, expected] of cases) {
      const result = await run(['for-each-ref', '--sort=refname', ...args]);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, '']);
    }
    assert.deepEqual(await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`))), before);
  } finally {
    await fs.destroy();
  }
});
