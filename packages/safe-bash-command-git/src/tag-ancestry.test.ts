import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Repository and results recorded with native Git 2.56.1, LC_ALL=C, TZ=UTC.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/tag-ancestry.json.gz', import.meta.url))).toString()) as {
  files: Record<string, string>;
  queries: { args: string[]; expected: { status: number; stdout: string; stderr: string } }[];
};

for (const { args, expected } of fixture.queries) {
  test(`${args.join(' ')} matches native Git through the published engine`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, data] of Object.entries(fixture.files)) {
        const path = `/repo/${name}`;
        await mkdirFusePath(fs, dirname(path), { recursive: true });
        await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
      }
      const result = await runner(fs)(args);
      assert.equal(result.exitCode, expected.status, result.stderr);
      assert.equal(result.stdout, Buffer.from(expected.stdout, 'base64').toString());
      assert.equal(result.stderr, Buffer.from(expected.stderr, 'base64').toString());
      for (const name of ['alpha.txt', 'feature.txt', '.git/HEAD', '.git/refs/heads/main', '.git/refs/tags/v1']) {
        assert.equal(Buffer.from(await readFuseFile(fs, `/repo/${name}`)).toString('base64'), fixture.files[name], `mutated ${name}`);
      }
    } finally {
      await fs.destroy();
    }
  });
}
