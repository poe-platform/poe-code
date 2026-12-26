import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Repository and results recorded with native Git 2.56.1, LC_ALL=C, TZ=UTC.
const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/tag-ancestry.json.gz', import.meta.url))).toString()) as {
  files: Record<string, string>;
};

for (const [options, expected] of [
  [['--long'], 'release-0-g8b5b75e\n'],
  [['--long', '--abbrev=10'], 'release-0-g8b5b75e5d7\n'],
  [['--long', '--exact-match'], 'release-0-g8b5b75e\n'],
  [['--long', '--exact-match', '--abbrev=10'], 'release-0-g8b5b75e5d7\n'],
  [[], 'release\n'],
  [['--exact-match', '--abbrev=10'], 'release\n'],
] as [string[], string][]) {
  test(`describe --tags ${options.join(' ')} HEAD matches native Git through the published engine`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, data] of Object.entries(files)) {
        const path = `/repo/${name}`;
        await mkdirFusePath(fs, dirname(path), { recursive: true });
        await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
      }
      const result = await runner(fs)(['describe', '--tags', ...options, 'HEAD']);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, '']);
      for (const name of ['alpha.txt', 'feature.txt', '.git/HEAD', '.git/refs/heads/main', '.git/refs/tags/release']) {
        assert.equal(Buffer.from(await readFuseFile(fs, `/repo/${name}`)).toString('base64'), files[name], `mutated ${name}`);
      }
    } finally {
      await fs.destroy();
    }
  });
}
