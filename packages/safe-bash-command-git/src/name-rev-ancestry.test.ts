import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git revision names resolve to the recorded merge commits', async () => {
  // Native Git 2.56.1 repository; equivalent names must preserve object identity.
  const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/tag-ancestry.json.gz', import.meta.url))).toString()) as { files: Record<string, string> };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = `/repo/${name}`;
      await mkdirFusePath(fs, dirname(path), { recursive: true });
      await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
    }
    const run = runner(fs);
    const cases = [
      ['HEAD^', 'c73aaa60615131c8a3f3921046142b2161c487c7'],
      ['v1^{}', '1d44b211b94a46986e71ab317ee3cd2a0c985c12'],
      ['HEAD^2', '0ac99014f511d548a45fd3bee179c83b662992d5'],
      ['HEAD~3', '4e7386e3ea098b02ea094e946e455cd121e1bc59'],
      ['HEAD', '8b5b75e5d7aacee99785a5c1f8510a2019e007fe'],
    ];
    for (const [rev, oid] of cases) {
      const named = await run(['name-rev', '--name-only', rev]);
      assert.deepEqual([named.exitCode, named.stderr], [0, '']);
      assert.notEqual(named.stdout.trim(), 'undefined');
      const resolved = await run(['rev-parse', '--verify', named.stdout.trim()]);
      assert.deepEqual([resolved.exitCode, resolved.stdout, resolved.stderr], [0, `${oid}\n`, ''], `${rev} named ${named.stdout.trim()}`);
    }
    for (const name of ['alpha.txt', 'feature.txt', '.git/HEAD', '.git/refs/heads/main', '.git/refs/tags/v1']) {
      assert.equal(Buffer.from(await readFuseFile(fs, `/repo/${name}`)).toString('base64'), files[name], `mutated ${name}`);
    }
  } finally {
    await fs.destroy();
  }
});
