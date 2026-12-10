import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const [command, option] of [['switch', '-c'], ['checkout', '-b']] as const) {
  test(`${command} ${option} preserves a staged addition when starting from another commit`, async () => {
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
    await ok(['checkout', 'main']);
    await write('z', 'local');
    await ok(['add', 'z']);
    const staged = await ok(['ls-files', '--stage', 'z']);
    const target = await ok(['rev-parse', 'topic']);

    await ok([command, option, 'work', 'topic']);

    assert.equal(await ok(['branch', '--show-current']), 'work\n');
    assert.equal(await ok(['rev-parse', 'HEAD']), target);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/a')), 'topic\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/b')), 'second\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/z')), 'local');
    assert.equal(await ok(['ls-files', '--stage', 'z']), staged);
    assert.equal(await ok(['show', ':z']), 'local');
    await ok(['commit', '-m', 'keep staged addition']);
    assert.equal(await ok(['show', 'HEAD:z']), 'local');
  });
}
