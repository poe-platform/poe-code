import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash list rejects reverse traversal without modifying the repository through WASM', async () => {
  const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/stash-native.json.gz', import.meta.url))).toString()) as { files: Record<string, string> };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = `/repo/${name}`;
      await mkdirFusePath(fs, dirname(path), { recursive: true });
      await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
    }
    const run = runner(fs);
    // Recorded native Git 2.56.1 result; no host Git is invoked.
    for (const options of [
      ['--reverse', '--format=%gd'],
      ['--format=%gd', '--reverse'],
      ['--reverse', '--max-count=0'],
    ]) {
      assert.deepEqual(await run(['stash', 'list', ...options]), {
        exitCode: 128,
        stdout: '',
        stderr: "fatal: options '--reverse' and '--walk-reflogs' cannot be used together\n",
      });
    }
    assert.deepEqual(await run(['stash', 'list', '--format=%gd', '-2']), {
      exitCode: 0, stdout: 'stash@{0}\nstash@{1}\n', stderr: '',
    });
    for (const [name, data] of Object.entries(files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/repo/${name}`)), Buffer.from(data, 'base64'), name);
    }
  } finally {
    await fs.destroy();
  }
});
