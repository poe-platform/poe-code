import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine follows only first parents for rev-list', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout.trim();
    };
    await ok(['init', '-b', 'main']);
    await ok(['commit', '--allow-empty', '-m', 'root']);
    const root = await ok(['rev-parse', 'HEAD']);
    await ok(['branch', 'feature']);
    await ok(['commit', '--allow-empty', '-m', 'main one']);
    const one = await ok(['rev-parse', 'HEAD']);
    await ok(['commit', '--allow-empty', '-m', 'main two']);
    const two = await ok(['rev-parse', 'HEAD']);
    await ok(['switch', '-q', 'feature']);
    await ok(['commit', '--allow-empty', '-m', 'side branch']);
    const side = await ok(['rev-parse', 'HEAD']);
    await ok(['switch', '-q', 'main']);
    await ok(['merge', '--no-ff', '-m', 'merge', 'feature']);
    const head = await ok(['rev-parse', 'HEAD']);
    const paths = ['HEAD', 'refs/heads/main', 'refs/heads/feature'];
    const before = await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`)));
    // Native Git's recorded traversal semantics, with this repository's object IDs.
    const cases: [string[], string][] = [
      [['--first-parent', 'HEAD'], `${head}\n${two}\n${one}\n${root}\n`],
      [['--count', '--first-parent', 'HEAD'], '4\n'],
      [['--first-parent', '--reverse', 'HEAD'], `${root}\n${one}\n${two}\n${head}\n`],
      [['--count', '--first-parent', '--reverse', 'HEAD'], '4\n'],
      [['--first-parent', '--max-count=2', '--reverse', 'HEAD'], `${two}\n${head}\n`],
      [['--count', 'HEAD'], '5\n'],
      [['--first-parent', 'feature'], `${side}\n${root}\n`],
      [['--count', '--first-parent', 'feature'], '2\n'],
    ];
    for (const [args, expected] of cases) {
      const result = await run(['rev-list', ...args]);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ''], args.join(' '));
    }
    assert.deepEqual(await Promise.all(paths.map(path => readFuseFile(fs, `/repo/.git/${path}`))), before);
  } finally {
    await fs.destroy();
  }
});
