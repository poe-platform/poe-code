import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const mode of ['--keep', '--merge']) {
  for (const localPath of ['a', 'b']) {
    test(`reset ${mode} ${localPath === 'a' ? 'rejects overlapping' : 'preserves unrelated'} local edits`, async () => {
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
      await ok(['add', '.']);
      await ok(['commit', '-m', 'base']);
      await ok(['checkout', '-b', 'topic']);
      await write('a', 'topic\n');
      await ok(['commit', '-am', 'topic']);
      const target = await ok(['rev-parse', 'HEAD']);
      await ok(['checkout', 'main']);
      await write(localPath, 'local');
      const head = await ok(['rev-parse', 'HEAD']);
      const index = await readFuseFile(fs, '/repo/.git/index');
      const reflog = await readFuseFile(fs, '/repo/.git/logs/HEAD');
      const result = await run(['reset', mode, 'topic']);
      assert.equal(result.exitCode, localPath === 'a' ? 128 : 0, result.stderr);
      assert.equal(await ok(['rev-parse', 'HEAD']), localPath === 'a' ? head : target);
      assert.equal(await ok(['show', 'HEAD:a']), localPath === 'a' ? 'base\n' : 'topic\n');
      assert.equal(await ok(['show', ':a']), localPath === 'a' ? 'base\n' : 'topic\n');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/repo/${localPath}`)), 'local');
      if (localPath === 'a') {
        assert.ok(result.stderr.includes("a"), result.stderr);
        assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
        assert.deepEqual(await readFuseFile(fs, '/repo/.git/logs/HEAD'), reflog);
      } else {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/a')), 'topic\n');
      }
    });
  }
}
