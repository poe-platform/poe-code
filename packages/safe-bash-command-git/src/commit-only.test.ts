import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const flags of [['--only'], ['-o'], []]) {
  test(`unchanged path commit ${flags.join(' ')} preserves the staged version`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    const write = (text: string) => writeFuseFile(fs, '/repo/report', new TextEncoder().encode(text));
    await ok(['init', '-b', 'main']);
    await write('baseline\n');
    await ok(['add', 'report']);
    await ok(['commit', '-m', 'baseline']);
    const head = await ok(['rev-parse', 'HEAD']);
    await write('staged only\n');
    await ok(['add', 'report']);
    await write('baseline\n');
    const index = await readFuseFile(fs, '/repo/.git/index');

    const result = await run(['commit', ...flags, '-m', 'chosen', '--', 'report']);
    assert.notEqual(result.exitCode, 0);
    assert.equal(await ok(['rev-parse', 'HEAD']), head);
    assert.equal(await ok(['log', '-1', '--format=%s']), 'baseline\n');
    assert.equal(await ok(['show', ':report']), 'staged only\n');
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/report')), 'baseline\n');

    await ok(['commit', ...flags, '--allow-empty', '-m', 'explicit empty', '--', 'report']);
    assert.equal(await ok(['log', '-1', '--format=%s']), 'explicit empty\n');
    assert.equal(await ok(['show', ':report']), 'baseline\n');
  });
}
