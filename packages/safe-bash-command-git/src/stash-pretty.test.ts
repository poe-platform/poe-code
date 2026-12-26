import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash pretty aliases and oneline match recorded native output through WASM', async () => {
  const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/stash-native.json.gz', import.meta.url))).toString()) as { files: Record<string, string> };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = `/repo/${name}`;
      await mkdirFusePath(fs, dirname(path), { recursive: true });
      await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
    }
    const logPath = '/repo/.git/logs/refs/stash';
    const log = Buffer.from(await readFuseFile(fs, logPath)).toString();
    await writeFuseFile(fs, logPath, Buffer.from(`${log.trimEnd().split('\n').at(-1)}\n`));
    const run = runner(fs);
    // Git 2.56.1 results for the fixture reduced to its latest entry.
    for (const [options, stdout] of [
      [[], 'stash@{0}: On main: fifth beta\n'],
      [['--pretty=format:%gd'], 'stash@{0}'],
      [['--pretty=tformat:%gd'], 'stash@{0}\n'],
      [['--oneline'], 'ee484b3 refs/stash@{0}: On main: fifth beta\n'],
      [['--pretty=oneline'], 'ee484b38c83b7323405604f60a89136ccb42dfe8 refs/stash@{0}: On main: fifth beta\n'],
      [['--format=%gd'], 'stash@{0}\n'],
      [['--format=%h %s'], 'ee484b3 On main: fifth beta\n'],
    ] as [string[], string][]) {
      assert.deepEqual(await run(['stash', 'list', ...options]), { exitCode: 0, stdout, stderr: '' }, options.join(' '));
    }
    await writeFuseFile(fs, logPath, Buffer.from(log));
    for (const [option, stdout] of [
      ['--pretty=format:%gd', 'stash@{0}\nstash@{1}'],
      ['--pretty=tformat:%gd', 'stash@{0}\nstash@{1}\n'],
    ]) {
      assert.deepEqual(await run(['stash', 'list', '-2', option]), { exitCode: 0, stdout, stderr: '' });
    }
  } finally {
    await fs.destroy();
  }
});
