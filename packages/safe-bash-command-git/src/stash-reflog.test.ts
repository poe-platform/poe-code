import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('native stash logs retain newest-first selection and append-order storage through the WASM bridge', async () => {
  // Repository recorded with native Git 2.56.1; no host Git is needed.
  const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/stash-native.json.gz', import.meta.url))).toString()) as { files: Record<string, string> };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = `/repo/${name}`;
      await mkdirFusePath(fs, dirname(path), { recursive: true });
      await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
    }
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.deepEqual([result.exitCode, result.stderr], [0, '']);
      return result.stdout;
    };
    const read = async (path: string) => Buffer.from(await readFuseFile(fs, `/repo/${path}`)).toString();
    assert.equal(await ok(['stash', 'list', '--format=%gd|%s']), 'stash@{0}|On main: fifth beta\nstash@{1}|On main: fourth café\nstash@{2}|On main: third alpha\nstash@{3}|On main: second beta\nstash@{4}|On main: first alpha\n');
    assert.equal(await ok(['stash', 'apply', '-q', 'stash@{0}']), '');
    assert.equal(await read('alpha.txt'), 'fifth beta\n');
    assert.equal(await ok(['show', 'stash@{1}:alpha.txt']), 'fourth café\n');
    await ok(['stash', 'drop', '-q', 'stash@{2}']);
    assert.equal(await ok(['show', 'stash@{2}:alpha.txt']), 'second beta\n');
    const log = await read('.git/logs/refs/stash');
    const records = log.trimEnd().split('\n');
    assert.equal(records[2].split(' ')[0], records[1].split(' ')[1]);
    const previous = await read('.git/refs/stash');
    await ok(['config', 'user.name', 'Tester']);
    await ok(['config', 'user.email', 'tester@example.com']);
    await writeFuseFile(fs, '/repo/alpha.txt', Buffer.from('sixth gamma\n'));
    await ok(['stash', 'push', '-q', '-m', 'sixth gamma']);
    const appended = await read('.git/logs/refs/stash');
    assert.ok(appended.startsWith(log));
    assert.equal(appended.slice(log.length).split(' ')[0], previous.trim());
    assert.equal(await ok(['stash', 'pop', '-q']), '');
    assert.equal(await read('alpha.txt'), 'sixth gamma\n');
    assert.equal(await read('.git/logs/refs/stash'), log);
    assert.equal(await read('.git/refs/stash'), previous);
  } finally {
    await fs.destroy();
  }
});
