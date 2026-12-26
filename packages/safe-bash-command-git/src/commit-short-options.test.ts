import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Recorded with native Git 2.56.1: these commits are silent and store the
// indicated message and file contents, including unstaged changes with -a.
for (const [options, stageAll] of [
  [['-q', '-m', 'initial'], false],
  [['-qm', 'initial'], false],
  [['-qminitial'], false],
  [['-q', '-minitial'], false],
  [['-qam', 'updated'], true],
  [['-qamupdated'], true],
] as const) {
  test(`commit ${options.join(' ')} matches native Git`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout;
    };
    const write = (name: string, text: string) => writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode(text));
    await ok(['init', '-b', 'main']);
    await ok(['config', 'user.name', 'Audit']);
    await ok(['config', 'user.email', 'audit@example.invalid']);
    await write('a', 'base\n');
    await ok(['add', 'a']);
    if (stageAll) {
      await ok(['commit', '-q', '-m', 'base']);
      await write('a', 'updated\n');
      await write('untracked', 'untouched\n');
    }

    assert.equal(await ok(['commit', ...options]), '');
    const object = await ok(['cat-file', '-p', 'HEAD']);
    assert.equal(object.split('\n\n')[1], stageAll ? 'updated\n' : 'initial\n');
    assert.equal(await ok(['show', 'HEAD:a']), stageAll ? 'updated\n' : 'base\n');
    assert.equal(await ok(['ls-tree', '--name-only', 'HEAD']), 'a\n');
    assert.equal(await ok(['diff', 'HEAD']), '');
  });
}
