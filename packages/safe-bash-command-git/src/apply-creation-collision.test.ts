import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

const creation = 'diff --git a/invoice b/invoice\nnew file mode 100644\nindex 0000000..86d4c2d\n--- /dev/null\n+++ b/invoice\n@@ -0,0 +1 @@\n+generated\n';

for (const flags of [[], ['--check'], ['--index'], ['--index', '--check']]) {
  test(`apply ${flags.join(' ')} rejects creation over an existing file without changing bytes`, async () => {
    for (const body of [new TextEncoder().encode('local-bill\n'), new Uint8Array(), new Uint8Array([255, 0, 13, 10])]) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
      await writeFuseFile(fs, '/repo/invoice', body);
      await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(creation));
      const result = await run(['apply', ...flags, 'delta.patch']);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.includes('invoice: already exists'), result.stderr);
      assert.deepEqual(await readFuseFile(fs, '/repo/invoice'), body);
      assert.equal((await run(['ls-files'])).stdout, '');
    }
  });
}

test('apply creates an absent destination and rejects a second application', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(creation));
  const check = await run(['apply', '--check', 'delta.patch']);
  assert.equal(check.exitCode, 0, check.stderr);
  await assert.rejects(statFusePath(fs, '/repo/invoice'));
  const applied = await run(['apply', 'delta.patch']);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), 'generated\n');
  assert.equal((await run(['apply', 'delta.patch'])).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), 'generated\n');
});

test('cached creation ignores an untracked working file and rejects an existing index entry', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/invoice', new TextEncoder().encode('local-bill\n'));
  await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(creation));
  const applied = await run(['apply', '--cached', 'delta.patch']);
  assert.equal(applied.exitCode, 0, applied.stderr);
  assert.equal((await run(['show', ':invoice'])).stdout, 'generated\n');
  assert.equal((await run(['apply', '--cached', 'delta.patch'])).exitCode, 1);
  assert.equal((await run(['show', ':invoice'])).stdout, 'generated\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), 'local-bill\n');
});

test('a later creation collision leaves earlier patch changes untouched', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/readme', new TextEncoder().encode('book\n'));
  await writeFuseFile(fs, '/repo/invoice', new TextEncoder().encode('local-bill\n'));
  await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(
    'diff --git a/readme b/readme\n--- a/readme\n+++ b/readme\n@@ -1 +1 @@\n-book\n+updated\n' + creation
  ));
  assert.equal((await run(['apply', 'delta.patch'])).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/readme')), 'book\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), 'local-bill\n');
});

test('reversing a deletion rejects an existing destination', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/invoice', new TextEncoder().encode('local-bill\n'));
  await writeFuseFile(fs, '/repo/delta.patch', new TextEncoder().encode(
    'diff --git a/invoice b/invoice\ndeleted file mode 100644\n--- a/invoice\n+++ /dev/null\n@@ -1 +0,0 @@\n-generated\n'
  ));
  const result = await run(['apply', '-R', 'delta.patch']);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes('invoice: already exists'), result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice')), 'local-bill\n');
});
