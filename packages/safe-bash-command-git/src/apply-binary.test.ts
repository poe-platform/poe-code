import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('apply rejects binary invoice patches through WASM without changing files or index', async () => {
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

  for (const flags of [[], ['--check'], ['--index'], ['--cached']]) {
    const result = await run(['apply', ...flags, 'delta.patch']);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes('binary patches are not supported'), result.stderr);
    assert.deepEqual(await readFuseFile(fs, '/repo/invoice'), invoice);
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
  }
});
