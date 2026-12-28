import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('ls-files --others applies standard exclusions only on request through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const directory of ['/repo', '/repo/sub', '/repo/cache', '/repo/empty']) {
      await mkdirFusePath(fs, directory, { recursive: true });
    }
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout;
    };
    const write = (name: string, contents: string) =>
      writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode(contents));
    await ok(['init', '-b', 'main']);
    await write('.gitignore', '*.ignored\ncache/\n');
    await ok(['add', '.']);
    await ok(['commit', '-m', 'initial']);
    for (const name of ['visible.txt', 'sub/visible.txt', 'note.ignored', 'sub/note.ignored', 'cache/item.txt']) {
      await write(name, 'data\n');
    }

    for (const option of ['-o', '--others']) {
      for (const nul of [false, true]) {
        const args = ['ls-files', option, ...(nul ? ['-z'] : [])];
        const separator = nul ? '\0' : '\n';
        assert.equal(await ok(args), ['cache/item.txt', 'note.ignored', 'sub/note.ignored', 'sub/visible.txt', 'visible.txt', ''].join(separator));
        assert.equal(await ok([...args, '--exclude-standard']), ['sub/visible.txt', 'visible.txt', ''].join(separator));
      }
    }
    assert.equal(await ok(['status', '--porcelain', '-uall']), '?? sub/visible.txt\n?? visible.txt\n');
    assert.equal(await ok(['ls-files', '-o', '-z', '--', 'sub']), 'sub/note.ignored\0sub/visible.txt\0');
    assert.equal(await ok(['ls-files', '-o', '--exclude-standard', '--', 'cache']), '');
    await ok(['add', '-f', 'note.ignored']);
    assert.equal(await ok(['ls-files', '-o', '--', 'note.ignored']), '');
    await ok(['rm', '--cached', '.gitignore']);
    assert.equal(await ok(['ls-files', '-o', '--', '.gitignore']), '.gitignore\n');
  } finally {
    await fs.destroy();
  }
});
