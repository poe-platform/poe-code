import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const option of ['--cached', '--index']) {
  test(`apply ${option} updates the index through WASM`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    const write = (path: string, text: string) => writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(text));
    await ok(['init', '-b', 'main']);
    await write('invoice', 'pending\n');
    await ok(['add', 'invoice']);
    await write('update.patch', '--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\n');
    await ok(['apply', option, 'update.patch']);
    assert.equal(await ok(['show', ':invoice']), 'paid\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), option === '--cached' ? 'pending\n' : 'paid\n');
    await write('invoice', 'local\n');
    const result = await run(['apply', option, '-R', 'update.patch']);
    assert.equal(result.exitCode === 0, option === '--cached');
    assert.equal(await ok(['show', ':invoice']), option === '--cached' ? 'pending\n' : 'paid\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), 'local\n');
  });
}
