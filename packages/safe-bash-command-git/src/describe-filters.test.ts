import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Existing native Git fixture; expected outputs recorded with LC_ALL=C, TZ=UTC.
const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/tag-ancestry.json.gz', import.meta.url))).toString()) as {
  files: Record<string, string>;
};

for (const [args, status, stdout] of [
  [['--tags', '--match', 'v[0-9]*', 'HEAD'], 0, 'v2-2-g8b5b75e\n'],
  [['--tags', '--match=v[0-9]*', 'HEAD'], 0, 'v2-2-g8b5b75e\n'],
  [['--tags', '--match', 'v[0-9]*'], 0, 'v2-2-g8b5b75e\n'],
  [['--tags', 'HEAD', '--match', 'v[0-9]*'], 0, 'v2-2-g8b5b75e\n'],
  [['--tags', '--exclude', 'release', 'HEAD'], 0, 'v-café\n'],
  [['--tags', '--exclude=release', 'HEAD'], 0, 'v-café\n'],
  [['--exclude=release', 'HEAD'], 0, 'v2-2-g8b5b75e\n'],
  [['--tags', '--match', 'missing*'], 128, ''],
  [['--tags', '--match=missing*', 'HEAD'], 128, ''],
  [['--tags', '--exclude', '*'], 128, ''],
  [['--tags', '--exclude=*', 'HEAD'], 128, ''],
  [['--tags', '--match', 'missing*', '--always'], 0, '8b5b75e\n'],
  [['--tags', '--match', 'v[0-9]*', '--match=release'], 0, 'release\n'],
  [['--tags', '--match', 'v*', '--exclude', 'v-*', '--exclude=v10'], 0, 'v2-2-g8b5b75e\n'],
  [['--tags', 'HEAD'], 0, 'release\n'],
] as [string[], number, string][]) {
  test(`describe ${args.join(' ')} matches native Git through the published engine`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, data] of Object.entries(files)) {
        const path = `/repo/${name}`;
        await mkdirFusePath(fs, dirname(path), { recursive: true });
        await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
      }
      const result = await runner(fs)(['describe', ...args]);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [status, stdout, status === 0 ? '' : 'fatal: No names found, cannot describe anything.\n']);
      for (const name of ['alpha.txt', '.git/HEAD', '.git/refs/heads/main', '.git/refs/tags/release', '.git/refs/tags/v2']) {
        assert.equal(Buffer.from(await readFuseFile(fs, `/repo/${name}`)).toString('base64'), files[name], `mutated ${name}`);
      }
    } finally {
      await fs.destroy();
    }
  });
}
