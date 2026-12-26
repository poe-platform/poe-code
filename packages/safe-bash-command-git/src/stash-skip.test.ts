import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash list rejects malformed skips and preserves numeric skips without changing files', async () => {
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
    for (const message of ['first', 'second']) {
      await write(message);
      await ok(['stash', 'push', '-m', message]);
    }
    await write('unsaved\n');
    const paths = ['a', '.git/HEAD', '.git/refs/heads/main', '.git/refs/stash', '.git/logs/refs/stash', '.git/config', '.git/index'];
    const before = await Promise.all(paths.map(path => readFuseFile(fs, '/repo/' + path)));

    // Recorded native Git 2.56.1 results. Native's missing --skip consumes refs/stash.
    for (const [options, value] of [
      [['--skip=no'], 'no'],
      [['--skip', 'no'], 'no'],
      [['--skip='], ''],
      [['--skip', ''], ''],
      [['--skip'], 'refs/stash'],
      [['--skip=-oops'], '-oops'],
      [['--skip=1x'], '1x'],
    ] as const) {
      for (const format of [[], ['--format=%gd']]) {
        assert.deepEqual(await run(['stash', 'list', ...format, ...options]), {
          exitCode: 128, stdout: '', stderr: `fatal: '${value}': not an integer\n`,
        });
      }
    }
    for (const [options, expected] of [
      [['--skip=-1'], 'stash@{0}\nstash@{1}\n'],
      [['--skip', '-2'], 'stash@{0}\nstash@{1}\n'],
      [['--skip=0'], 'stash@{0}\nstash@{1}\n'],
      [['--skip', '1'], 'stash@{1}\n'],
      [['--skip=8'], ''],
      [['--skip=-1', '-1'], 'stash@{0}\n'],
    ] as const) {
      assert.equal(await ok(['stash', 'list', '--format=%gd', ...options]), expected);
    }
    assert.deepEqual(await Promise.all(paths.map(path => readFuseFile(fs, '/repo/' + path))), before);
  } finally {
    await fs.destroy();
  }
});
