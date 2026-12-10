import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const [name, before, after, hunk] of [
  ['CRLF', 'a\r\nb\r\n', 'a\r\nc\r\n', '@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\r\n'],
  ['LF', 'a\nb\n', 'a\nc\n', '@@ -1,2 +1,2 @@\n a\n-b\n+c\n'],
  ['no final newline', 'b', 'c', '@@ -1 +1 @@\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n'],
]) {
  test(`apply preserves ${name} through the Wasm adapter`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    await writeFuseFile(fs, '/repo/ledger', new TextEncoder().encode(before));
    await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(
      `diff --git a/ledger b/ledger\n--- a/ledger\n+++ b/ledger\n${hunk}`,
    ));
    for (const [args, expected] of [
      [['apply', '--check', 'delta.patch'], before],
      [['apply', 'delta.patch'], after],
      [['apply', '-R', 'delta.patch'], before],
    ] as const) {
      const result = await run([...args]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, '/repo/ledger'), new TextEncoder().encode(expected));
    }
  });
}

test('apply rejects mismatched line endings without rewriting the file', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  const original = new TextEncoder().encode('a\r\nb\r\n');
  await writeFuseFile(fs, '/repo/ledger', original);
  await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(
    'diff --git a/ledger b/ledger\nindex c30dea8..06c9c76 100644\n--- a/ledger\n+++ b/ledger\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n',
  ));
  const result = await run(['apply', 'delta.patch']);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.deepEqual(await readFuseFile(fs, '/repo/ledger'), original);
});
