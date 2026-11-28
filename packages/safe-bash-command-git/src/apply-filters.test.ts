import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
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

for (const filters of [
  ['--exclude=shipment'],
  ['--include=invoice'],
  ['--exclude', 'shipment'],
  ['--include', 'invoice'],
  ['--include=invoice', '--exclude=*'],
]) {
  test(`apply ${filters.join(' ')} preserves the shipment through WASM`, async () => {
    const fs = new MemoryFileSystem();
    await fs.mkdir('/repo', { recursive: true });
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    for (const [name, contents] of [['invoice', 'pending\n'], ['shipment', 'queued\n'], ['update.patch', patch]]) {
      await fs.writeFile(`/repo/${name}`, new TextEncoder().encode(contents));
    }
    const result = await run(['apply', 'update.patch', ...filters]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(new TextDecoder().decode(await fs.readFile('/repo/invoice')), 'paid\n');
    assert.equal(new TextDecoder().decode(await fs.readFile('/repo/shipment')), 'queued\n');
  });
}
