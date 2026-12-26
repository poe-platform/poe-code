import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash list filters commit messages before skip/count and retains original selectors', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout;
    };
    const write = (text: string) => writeFuseFile(fs, '/repo/a', new TextEncoder().encode(text));
    await ok(['init', '-b', 'main']);
    await write('base\n');
    await ok(['add', 'a']);
    await ok(['commit', '-m', 'initial']);
    assert.equal(await ok(['stash', 'list', '--grep=alpha', '--format=%gd']), '');
    for (const message of ['first alpha', 'second beta', 'third alpha', 'fourth café', 'fifth beta']) {
      await write(message);
      await ok(['stash', 'push', '-m', message]);
    }
    // Recorded native Git outputs; the fixture and execution remain in memory.
    const cases: [string[], number[]][] = [
      [[], [0, 1, 2, 3, 4]],
      [['--grep=alpha'], [2, 4]],
      [['--grep=absent'], []],
      [['--grep=ALPHA'], []],
      [['--grep=ALPHA', '-i'], [2, 4]],
      [['--grep', 'ALPHA', '--regexp-ignore-case'], [2, 4]],
      [['--grep=café'], [1]],
      [['--grep=alpha', '--grep=beta'], [0, 2, 3, 4]],
      [['--grep=alpha', '--grep=beta', '--all-match'], []],
      [['--grep=alpha', '--grep=third', '--all-match'], [2]],
      [['--invert-grep', '--grep=alpha'], [0, 1, 3]],
      [['--invert-grep', '--all-match', '--grep=alpha', '--grep=beta'], [1]],
      [['--grep=alpha', '-1'], [2]],
      [['--grep=alpha', '--skip=1'], [4]],
      [['-1', '--skip=1', '--grep=alpha'], [4]],
      [['--grep=alpha', '--max-count=0'], []],
      [['--grep=alpha|beta'], []],
      [['--grep=alpha\\|beta'], [0, 2, 3, 4]],
      [['-E', '--grep=alpha|beta'], [0, 2, 3, 4]],
      [['-F', '--grep=alpha.*'], []],
      [['--grep=alpha\nbeta'], [0, 2, 3, 4]],
    ];
    for (const [options, indices] of cases) {
      assert.equal(await ok(['stash', 'list', '--format=%gd', ...options]),
        indices.map(index => `stash@{${index}}\n`).join(''), options.join(' '));
    }
    assert.equal(await ok(['stash', 'list', '--grep=alpha', '--skip=1', '-1']),
      'stash@{4}: On main: first alpha\n');
  } finally {
    await fs.destroy();
  }
});
