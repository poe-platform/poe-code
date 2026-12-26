import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

const { files } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/tag-ancestry.json.gz', import.meta.url))).toString()) as {
  files: Record<string, string>;
};
const commit = '1d44b211b94a46986e71ab317ee3cd2a0c985c12';
const identity = 'Audit User <audit@example.invalid>';
const date = 'Sat Jan 1 00:00:01 2000 +0000';

// Exact outputs recorded with native Git; tests run entirely in memory.
for (const command of ['log', 'show']) {
  test(`published Git engine renders ${command} presets and preserves literal templates`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, data] of Object.entries(files)) {
        const path = `/repo/${name}`;
        await mkdirFusePath(fs, dirname(path), { recursive: true });
        await writeFuseFile(fs, path, Buffer.from(data, 'base64'));
      }
      const run = runner(fs);
      for (const [format, stdout] of [
        ['raw', `commit ${commit}\ntree 84825162924c725d8e571ecdf7d2b7fdf3738a14\nparent 4e7386e3ea098b02ea094e946e455cd121e1bc59\nauthor ${identity} 946684801 +0000\ncommitter ${identity} 946684801 +0000\n\n    second subject\n`],
        ['fuller', `commit ${commit}\nAuthor:     ${identity}\nAuthorDate: ${date}\nCommit:     ${identity}\nCommitDate: ${date}\n\n    second subject\n`],
        ['medium', `commit ${commit}\nAuthor: ${identity}\nDate:   ${date}\n\n    second subject\n`],
        ['format:raw', 'raw'],
        ['tformat:fuller', 'fuller\n'],
      ]) {
        const result = await run([command, '-1', '--no-patch', `--format=${format}`, 'HEAD~2']);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ''], format);
      }
      for (const name of ['alpha.txt', 'feature.txt', '.git/HEAD', '.git/refs/heads/main', '.git/refs/tags/v1']) {
        assert.equal(Buffer.from(await readFuseFile(fs, `/repo/${name}`)).toString('base64'), files[name], `mutated ${name}`);
      }
    } finally {
      await fs.destroy();
    }
  });
}
