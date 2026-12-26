import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash selectors format the reflog date and timezone through WASM', async () => {
  // Repository and expected output recorded with native Git; no host Git needed.
  const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/stash-native.json.gz', import.meta.url))).toString()) as { files: Record<string, string> };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, bytes] of Object.entries(files)) {
      await mkdirFusePath(fs, dirname(`/repo/${name}`), { recursive: true });
      await writeFuseFile(fs, `/repo/${name}`, Buffer.from(bytes, 'base64'));
    }
    const run = runner(fs);
    for (const [mode, selector] of [
      ['iso-strict', '2000-01-05T12:00:00Z'],
      ['raw', '947073600 +0000'],
      ['unix', '947073600'],
      ['short', '2000-01-05'],
    ]) {
      assert.deepEqual(await run(['stash', 'list', '-1', '--format=%gd', `--date=${mode}`]), {
        exitCode: 0, stdout: `stash@{${selector}}\n`, stderr: '',
      });
    }
    const path = '/repo/.git/logs/refs/stash';
    const original = Buffer.from(await readFuseFile(fs, path)).toString();
    // The commit still says January 5; the reflog's date crosses a year boundary.
    const changed = original.replace('947073600 +0000', '946684800 -0330');
    await writeFuseFile(fs, path, Buffer.from(changed));
    assert.deepEqual(await run(['stash', 'list', '-1', '--format=%gd', '--date', 'iso-strict']), {
      exitCode: 0, stdout: 'stash@{1999-12-31T20:30:00-03:30}\n', stderr: '',
    });
    assert.deepEqual(await run(['stash', 'list', '-1', '--date=short']), {
      exitCode: 0, stdout: 'stash@{1999-12-31}: On main: fifth beta\n', stderr: '',
    });
    assert.deepEqual(await run(['stash', 'list', '--format=%gd']), {
      exitCode: 0, stdout: 'stash@{0}\nstash@{1}\nstash@{2}\nstash@{3}\nstash@{4}\n', stderr: '',
    });
    assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), changed);
  } finally {
    await fs.destroy();
  }
});
