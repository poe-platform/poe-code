import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git name-rev --tags selects only tag-derived names', async () => {
  // Repository and --tags results recorded with native Git 2.56.1.
  const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/tag-ancestry.json.gz', import.meta.url))).toString()) as { files: Record<string, string> };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = `/repo/${name}`;
      await mkdirFusePath(fs, dirname(path), { recursive: true });
      await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
    }
    const run = runner(fs);
    for (const [rev, name, oid] of [
      ['HEAD', 'release^0', '8b5b75e5d7aacee99785a5c1f8510a2019e007fe'],
      ['HEAD^2', 'release^2', '0ac99014f511d548a45fd3bee179c83b662992d5'],
      ['v0', 'v0', '4e7386e3ea098b02ea094e946e455cd121e1bc59'],
    ]) {
      const named = await run(['name-rev', '--name-only', '--tags', rev]);
      assert.deepEqual([named.exitCode, named.stdout, named.stderr], [0, `${name}\n`, '']);
      const resolved = await run(['rev-parse', '--verify', named.stdout.trim()]);
      assert.deepEqual([resolved.exitCode, resolved.stdout, resolved.stderr], [0, `${oid}\n`, '']);
    }
    const type = await run(['cat-file', '-t', 'v1']);
    assert.deepEqual([type.exitCode, type.stdout, type.stderr], [0, 'tag\n', '']);
    const contents = await run(['cat-file', '-p', 'v1']);
    assert.deepEqual([contents.exitCode, contents.stdout, contents.stderr], [0, 'object 1d44b211b94a46986e71ab317ee3cd2a0c985c12\ntype commit\ntag v1\ntagger Audit User <audit@example.invalid> 946684801 +0000\n\nVersion one\n\nDetails line one\nDetails line two\n', '']);
    for (const name of ['alpha.txt', 'feature.txt', '.git/HEAD', '.git/refs/heads/main', '.git/refs/tags/v1']) {
      assert.equal(Buffer.from(await readFuseFile(fs, `/repo/${name}`)).toString('base64'), files[name], `mutated ${name}`);
    }
  } finally {
    await fs.destroy();
  }
});
