import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const args of [
  ['clean', '-f', '-e', 'invoice.txt'],
  ['clean', '-f', '--exclude=invoice.txt'],
  ['clean', '-fdx', '-e', 'invoice.txt'],
]) {
  test(`${args.join(' ')} preserves excluded files through the WASM adapter`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo/docs', { recursive: true });
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    for (const path of ['invoice.txt', 'scratch.txt', 'docs/invoice.txt', 'docs/scratch.txt']) {
      await writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(`${path}\n`));
    }
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/invoice.txt')), 'invoice.txt\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/docs/invoice.txt')), 'docs/invoice.txt\n');
    assert.equal((await readFuseDirectory(fs, '/repo')).some(entry => new TextDecoder().decode(entry.name) === 'scratch.txt'), false);
    assert.equal((await readFuseDirectory(fs, '/repo/docs')).some(entry => new TextDecoder().decode(entry.name) === 'scratch.txt'), args[1] !== '-fdx');
    assert.equal(result.stdout.includes('invoice.txt'), false);
  });
}
