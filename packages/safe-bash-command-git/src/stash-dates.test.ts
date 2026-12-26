import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash date cutoffs preserve native boundaries and selectors through the WASM bridge', async () => {
  // Repository and expected output recorded with native Git; tests need no host Git.
  const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/stash-native.json.gz', import.meta.url))).toString()) as { files: Record<string, string> };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, bytes] of Object.entries(files)) {
      await mkdirFusePath(fs, dirname(`/repo/${name}`), { recursive: true });
      await writeFuseFile(fs, `/repo/${name}`, Buffer.from(bytes, 'base64'));
    }
    const run = runner(fs);
    for (const [options, stdout] of [
      [[], 'stash@{0}\nstash@{1}\nstash@{2}\nstash@{3}\nstash@{4}\n'],
      [['--since=2000-01-04T00:00:00+0000'], 'stash@{0}\nstash@{1}\n'],
      [['--until=2000-01-03T23:59:59+0000'], 'stash@{2}\nstash@{3}\nstash@{4}\n'],
      [['--since=2000-01-04T12:00:00+0000'], 'stash@{0}\nstash@{1}\n'],
      [['--since=2000-01-04T12:00:01+0000'], 'stash@{0}\n'],
      [['--until=2000-01-03T12:00:00+0000'], 'stash@{2}\nstash@{3}\nstash@{4}\n'],
      [['--until=2000-01-03T11:59:59+0000'], 'stash@{3}\nstash@{4}\n'],
      [['--since=2000-01-06T00:00:00+0000'], ''],
      [['--until=1999-12-31T23:59:59+0000'], ''],
      [['--since=1999-12-31T00:00:00+0000', '--until=2000-01-06T00:00:00+0000'], 'stash@{0}\nstash@{1}\nstash@{2}\nstash@{3}\nstash@{4}\n'],
      [['--since', '2000-01-02T12:00:00Z', '--until', '2000-01-04T12:00:00Z', '--skip=1', '-1'], 'stash@{2}\n'],
      [['--until=2000-01-03T23:59:59+0000', '--skip=1', '--max-count=1'], 'stash@{3}\n'],
    ] as const) {
      assert.deepEqual(await run(['stash', 'list', '--format=%gd', ...options]), {
        exitCode: 0, stdout, stderr: '',
      }, options.join(' '));
    }
    assert.deepEqual(await run(['stash', 'list', '--until=2000-01-03T23:59:59+0000', '--skip=1', '-1']), {
      exitCode: 0, stdout: 'stash@{3}: On main: second beta\n', stderr: '',
    });
    for (const [name, bytes] of Object.entries(files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/repo/${name}`)), Buffer.from(bytes, 'base64'));
    }
  } finally {
    await fs.destroy();
  }
});
