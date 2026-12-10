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
diff --git a/shipment b/shipment
--- a/shipment
+++ b/shipment
@@ -1 +1 @@
-queued
+sent
`;

for (const shipment of ['manual\n', 'queued\n']) {
  test(`apply publishes all files only when the entire patch matches (${shipment.trim()})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    for (const [path, text] of [['invoice', 'pending\n'], ['shipment', shipment], ['update.patch', patch]]) {
      await writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(text));
    }
    const result = await run(['apply', 'update.patch']);
    const matches = shipment === 'queued\n';
    assert.equal(result.exitCode, matches ? 0 : 1, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), matches ? 'paid\n' : 'pending\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/shipment')), matches ? 'sent\n' : shipment);
  });
}
