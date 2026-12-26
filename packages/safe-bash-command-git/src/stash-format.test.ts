import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash list formats commit IDs and reflog selectors with native line endings', async () => {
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
    assert.equal(await ok(['stash', 'list', '--format=%H']), '');
    await write('first\n');
    await ok(['stash', 'push', '-m', 'first']);
    const first = await ok(['rev-parse', 'refs/stash']);
    await write('second\n');
    await ok(['stash', 'push', '-m', 'second']);
    const second = await ok(['rev-parse', 'refs/stash']);
    const display = await ok(['stash', 'list']);

    assert.equal(await ok(['stash', 'list', '--format=%H']), second + first);
    assert.equal(await ok(['stash', 'list', '--format=%gd']), 'stash@{0}\nstash@{1}\n');
    assert.equal(await ok(['stash', 'list', '--format', '%gd %H']), `stash@{0} ${second}stash@{1} ${first}`);
    assert.equal(await ok(['stash', 'list', '--format=%%gd %gd%n']), '%gd stash@{0}\n\n%gd stash@{1}\n\n');
    // Recorded native Git count/skip results retain the original reflog selector.
    for (const options of [['-1'], ['-n', '1'], ['-n1'], ['--max-count=1']]) {
      assert.equal(await ok(['stash', 'list', ...options, '--format=%gd']), 'stash@{0}\n');
    }
    assert.equal(await ok(['stash', 'list', '--max-count=0', '--format=%gd']), '');
    assert.equal(await ok(['stash', 'list', '--skip=1', '-1', '--format=%gd']), 'stash@{1}\n');
    assert.equal(await ok(['stash', 'list', '-1', '--skip=1', '--format=format:%gd']), 'stash@{1}');
    assert.equal(await ok(['stash', 'list', '--skip=8', '--format=%gd']), '');
    assert.equal(await ok(['stash', 'list', '--max-count=8', '--format=%gd']), 'stash@{0}\nstash@{1}\n');
    for (const options of [['--max-count=-1'], ['--max-count=-2'], ['--max-count', '-2'], ['-n-1'], ['-n', '-2']]) {
      assert.equal(await ok(['stash', 'list', ...options, '--format=%gd']), 'stash@{0}\nstash@{1}\n');
      assert.equal(await ok(['stash', 'list', '--skip=1', ...options, '--format=%gd']), 'stash@{1}\n');
      assert.equal(await ok(['stash', 'list', ...options]), display);
    }
    for (const [options, value] of [
      [['--max-count=oops'], 'oops'], [['--max-count=-oops'], '-oops'],
      [['--max-count', 'oops'], 'oops'], [['-noops'], 'oops'],
      [['-n-oops'], '-oops'], [['-n', 'oops'], 'oops'], [['--max-count='], ''],
    ] as const) {
      assert.deepEqual(await run(['stash', 'list', ...options]), {
        exitCode: 128, stdout: '', stderr: `fatal: '${value}': not an integer\n`,
      });
    }
    assert.equal(await ok(['stash', 'list', '--skip=1', '-1']), 'stash@{1}: On main: first\n');
    assert.equal(await ok(['rev-parse', 'refs/stash']), second);
    assert.equal(await ok(['stash', 'list']), display);
  } finally {
    await fs.destroy();
  }
});
