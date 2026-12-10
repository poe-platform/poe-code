import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('rm --cached refuses to discard unique staged content without changing any selected file', async () => {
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
  await write('a', 'base\n');
  await write('b', 'second\n');
  await ok(['add', 'a', 'b']);
  await ok(['commit', '-m', 'base']);
  const head = await ok(['rev-parse', 'HEAD']);
  await write('a', 'staged');
  await ok(['add', 'a']);
  await write('a', 'newer');
  const index = await readFuseFile(fs, '/repo/.git/index');

  const result = await run(['rm', '--cached', 'b', 'a']);

  assert.equal(result.exitCode, 1, result.stderr);
  assert.match(result.stderr, /staged content different from both/);
  assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
  assert.equal(await ok(['show', ':a']), 'staged');
  assert.equal(await ok(['show', ':b']), 'second\n');
  assert.equal(await ok(['rev-parse', 'HEAD']), head);
  assert.equal(await ok(['show', 'HEAD:a']), 'base\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/a')), 'newer');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/b')), 'second\n');

  await ok(['rm', '--cached', '--force', 'a']);
  assert.equal(await ok(['ls-files']), 'b\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/a')), 'newer');
});
