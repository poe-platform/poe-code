import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('apply checks, stages, and reverses binary patches through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  const invoice = new TextEncoder().encode('Order\0Amount 40');
  await writeFuseFile(fs, '/repo/invoice', invoice);
  assert.equal((await run(['add', 'invoice'])).exitCode, 0);
  const index = await readFuseFile(fs, '/repo/.git/index');
  await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(`diff --git a/invoice b/invoice
index 5f9c6b526befa32b1806dbcfbbd7978f9946bbdd..51b9510565f563b17c5b769f0bf5cf4369de07a2 100644
GIT binary patch
literal 15
WcmeY-N=YqZaLmmw%_~tbHvj-C4g~lB

literal 15
WcmeY-N=YqZaLmmw%_~tbF#rH62n6*2

`));

  for (const flags of [['--check'], ['--index', '--check'], ['--cached', '--check']]) {
    const result = await run(['apply', ...flags, 'delta.patch']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.deepEqual(await readFuseFile(fs, '/repo/invoice'), invoice);
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
  }
  const applied = await run(['apply', '--index', 'delta.patch']);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(applied.stdout, '');
  assert.equal(applied.stderr, '');
  const updated = new TextEncoder().encode('Order\0Amount 70');
  assert.deepEqual(await readFuseFile(fs, '/repo/invoice'), updated);
  assert.equal((await run(['show', ':invoice'])).stdout, 'Order\0Amount 70');
  const reversed = await run(['apply', '--cached', '-R', 'delta.patch']);
  assert.equal(reversed.exitCode, 0, reversed.stderr);
  assert.equal(reversed.stdout, '');
  assert.equal(reversed.stderr, '');
  assert.deepEqual(await readFuseFile(fs, '/repo/invoice'), updated);
  assert.equal((await run(['show', ':invoice'])).stdout, 'Order\0Amount 40');
});


test('apply copy patches preserve the source and stage the edited copy through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/report', new TextEncoder().encode('book\n'));
  assert.equal((await run(['add', 'report'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/copy.patch', new TextEncoder().encode(`diff --git a/report b/receipt
similarity index 50%
copy from report
copy to receipt
--- a/report
+++ b/receipt
@@ -1 +1 @@
-book
+paid
`));
  const result = await run(['apply', '--index', 'copy.patch']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.deepEqual(await readFuseFile(fs, '/repo/report'), new TextEncoder().encode('book\n'));
  assert.deepEqual(await readFuseFile(fs, '/repo/receipt'), new TextEncoder().encode('paid\n'));
  assert.equal((await run(['show', ':report'])).stdout, 'book\n');
  assert.equal((await run(['show', ':receipt'])).stdout, 'paid\n');
});
