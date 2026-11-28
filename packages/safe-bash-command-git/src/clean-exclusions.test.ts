import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const args of [
  ['clean', '-f', '-e', 'invoice.txt'],
  ['clean', '-f', '--exclude=invoice.txt'],
  ['clean', '-fdx', '-e', 'invoice.txt'],
]) {
  test(`${args.join(' ')} preserves excluded files through the WASM adapter`, async () => {
    const fs = new MemoryFileSystem();
    await fs.mkdir('/repo/docs', { recursive: true });
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    for (const path of ['invoice.txt', 'scratch.txt', 'docs/invoice.txt', 'docs/scratch.txt']) {
      await fs.writeFile(`/repo/${path}`, new TextEncoder().encode(`${path}\n`));
    }
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await fs.readFile('/repo/invoice.txt')), 'invoice.txt\n');
    assert.equal(new TextDecoder().decode(await fs.readFile('/repo/docs/invoice.txt')), 'docs/invoice.txt\n');
    assert.equal((await fs.readdir('/repo')).some(entry => entry.name === 'scratch.txt'), false);
    assert.equal((await fs.readdir('/repo/docs')).some(entry => entry.name === 'scratch.txt'), args[1] !== '-fdx');
    assert.equal(result.stdout.includes('invoice.txt'), false);
  });
}
