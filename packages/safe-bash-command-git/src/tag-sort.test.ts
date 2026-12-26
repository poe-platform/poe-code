import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('tag listing honors sort keys and glob patterns through the published engine', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout;
    };
    await ok(['init', '-b', 'main']);
    await ok(['commit', '--allow-empty', '-m', 'initial']);
    for (const name of ['release', 'v-café', 'v0', 'v1', 'v2', 'v10']) {
      await ok(['tag', name]);
    }
    // Recorded Git 2.56.1 output, without invoking host Git.
    const byName = 'release\nv-café\nv0\nv1\nv10\nv2\n';
    assert.equal(await ok(['tag']), byName);
    assert.equal(await ok(['tag', '-l', '--sort=refname']), byName);
    for (const [key, expected] of [
      ['refname', byName],
      ['-refname', 'v2\nv10\nv1\nv0\nv-café\nrelease\n'],
      ['version:refname', 'release\nv-café\nv0\nv1\nv2\nv10\n'],
      ['v:refname', 'release\nv-café\nv0\nv1\nv2\nv10\n'],
      ['-version:refname', 'v10\nv2\nv1\nv0\nv-café\nrelease\n'],
      ['creatordate', byName],
    ] as const) {
      assert.equal(await ok(['tag', '-l', `--sort=${key}`]), expected);
      assert.equal(await ok(['tag', '-l', '--sort', key]), expected);
    }
    assert.equal(await ok(['tag', '-l', 'v[0-9]*', '--sort', 'v:refname']), 'v0\nv1\nv2\nv10\n');
  } finally {
    await fs.destroy();
  }
});
