import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const existingIndex of [false, true]) {
  test(`add directory stages every file with ${existingIndex ? 'an existing' : 'no'} index`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo/assets', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    await ok(['init', '-b', 'main']);
    if (existingIndex) {
      await writeFuseFile(fs, '/repo/base', new TextEncoder().encode('base\n'));
      await ok(['add', 'base']);
    }
    for (const size of [4096, 4097]) {
      await writeFuseFile(fs, `/repo/assets/${size}.bin`, new Uint8Array(size).fill(97));
    }

    assert.deepEqual(await run(['add', 'assets']), { exitCode: 0, stdout: '', stderr: '' });
    assert.equal(await ok(['ls-files', 'assets']), 'assets/4096.bin\nassets/4097.bin\n');
    for (const size of [4096, 4097]) {
      assert.equal(await ok(['show', `:assets/${size}.bin`]), 'a'.repeat(size));
      assert.deepEqual(await readFuseFile(fs, `/repo/assets/${size}.bin`), new Uint8Array(size).fill(97));
    }
  });
}

for (const command of ['checkout', 'switch', 'merge']) {
  for (const size of [4096, 4097]) {
    test(`${command} protects a ${size}-byte untracked file from an incoming tracked file`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      const ok = async (args: string[]) => {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
        return result.stdout;
      };
      await ok(['init', '-b', 'main']);
      await writeFuseFile(fs, '/repo/base', new TextEncoder().encode('base\n'));
      await ok(['add', '.']);
      await ok(['commit', '-m', 'base']);
      await ok(['switch', '-c', 'topic']);
      await writeFuseFile(fs, '/repo/incoming', new TextEncoder().encode('tracked\n'));
      await ok(['add', 'incoming']);
      await ok(['commit', '-m', 'incoming file']);
      await ok(['switch', 'main']);
      const local = new Uint8Array(size).fill(97);
      await writeFuseFile(fs, '/repo/incoming', local);
      const head = await ok(['rev-parse', 'HEAD']);
      const index = await readFuseFile(fs, '/repo/.git/index');

      const result = await run([command, 'topic']);

      assert.notEqual(result.exitCode, 0, result.stdout);
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.includes('incoming'), result.stderr);
      assert.equal(await ok(['rev-parse', 'HEAD']), head);
      assert.equal(await ok(['branch', '--show-current']), 'main\n');
      assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
      assert.deepEqual(await readFuseFile(fs, '/repo/incoming'), local);
    });
  }
}
