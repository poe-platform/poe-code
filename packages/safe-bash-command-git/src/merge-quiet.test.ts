import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const flags of [[], ['-q'], ['--quiet']]) {
  test(`fast-forward merge ${flags[0] ?? '(nonquiet)'} preserves output, repository changes, and errors`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo');
      const run = runner(fs);
      const ok = async (args: string[]) => {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        return result.stdout;
      };
      const write = (text: string) => writeFuseFile(fs, '/repo/file', new TextEncoder().encode(text));
      await ok(['init', '-b', 'main']);
      await write('base\n');
      await ok(['add', 'file']);
      await ok(['commit', '-m', 'base']);
      await ok(['checkout', '-q', '-b', 'feature']);
      await write('feature\n');
      await ok(['commit', '-am', 'feature']);
      const target = await ok(['rev-parse', 'HEAD']);
      await ok(['checkout', '-q', 'main']);
      const head = await ok(['rev-parse', 'HEAD']);
      await write('local\n');
      const normal = await run(['merge', '--ff-only', 'feature']);
      const failed = await run(['merge', '--ff-only', ...flags, 'feature']);
      assert.notEqual(normal.exitCode, 0);
      assert.notEqual(normal.stderr, '');
      assert.equal(failed.exitCode, normal.exitCode);
      assert.equal(failed.stdout, normal.stdout);
      assert.equal(failed.stderr, normal.stderr);
      assert.equal(await ok(['rev-parse', 'HEAD']), head);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'local\n');
      await write('base\n');
      // Recorded native Git 2.56.1: successful quiet merges have empty stdout/stderr.
      // Keep the existing nonquiet success line as a neighboring control.
      assert.equal(await ok(['merge', '--ff-only', ...flags, 'feature']), flags.length ? '' : `Merged ${target}`);
      assert.equal(await ok(['rev-parse', 'HEAD']), target);
      assert.equal(await ok(['branch', '--show-current']), 'main\n');
      assert.equal(await ok(['show', ':file']), 'feature\n');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'feature\n');
      assert.equal(await ok(['status', '--porcelain']), '');
    } finally {
      await fs.destroy();
    }
  });
}
