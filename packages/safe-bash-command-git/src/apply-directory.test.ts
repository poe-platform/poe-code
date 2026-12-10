import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

const patch = `diff --git a/invoice b/invoice
--- a/invoice
+++ b/invoice
@@ -1 +1 @@
-pending
+paid
`;

for (const flags of [['--directory=regional'], ['--directory', 'regional']]) {
  test(`apply ${flags.join(' ')} changes only the regional invoice through WASM`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo/regional', { recursive: true });
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    for (const [name, contents] of [['invoice', 'pending\n'], ['regional/invoice', 'pending\n'], ['update.patch', patch]]) {
      await writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode(contents));
    }
    const result = await run(['apply', ...flags, 'update.patch']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), 'pending\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/regional/invoice')), 'paid\n');
  });
}
