import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, removeFusePath, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const command of ['switch', 'checkout']) {
  test(`${command} preserves an unrelated deletion for add -u and commit`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    await ok(['init', '-b', 'main']);
    await writeFuseFile(fs, '/repo/report', new TextEncoder().encode('baseline\n'));
    await ok(['add', 'report']);
    await ok(['commit', '-m', 'baseline']);
    await ok(['checkout', '-b', 'next']);
    await writeFuseFile(fs, '/repo/rates', new TextEncoder().encode('rates\n'));
    await ok(['add', 'rates']);
    await ok(['commit', '-m', 'rates']);
    await ok(['checkout', 'main']);
    await removeFusePath(fs, '/repo/report');

    await ok([command, 'next']);

    assert.equal(await ok(['branch', '--show-current']), 'next\n');
    await assert.rejects(statFusePath(fs, '/repo/report'), { code: 'ENOENT' });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/rates')), 'rates\n');
    assert.equal(await ok(['show', ':report']), 'baseline\n');
    assert.equal(await ok(['diff', '--cached', '--name-only']), '');
    await ok(['add', '-u']);
    assert.equal(await ok(['diff', '--cached', '--name-only']), 'report\n');
    await ok(['commit', '-m', 'remove report']);
    assert.equal(await ok(['ls-tree', '--name-only', 'HEAD']), 'rates\n');
  });
}
