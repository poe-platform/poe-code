import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { xanCommands } from '../../src/commands/xan/index.js';

test('published xan samples approximate counts and preserves parallel shell output', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/data.csv', new TextEncoder().encode('v\n' + 'x\n'.repeat(128) + 'xxxxxxx\n'.repeat(4096)));
  const approximate = await shell.exec('xan count --approx /data.csv -o /estimate');
  assert.equal(approximate.exitCode, 0, approximate.stderr);
  assert.equal(approximate.stdout, '');
  assert.equal(approximate.stderr, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/estimate')), '16512\n');
  const parallel = await shell.exec('xan count --threads 2 /data.csv');
  assert.equal(parallel.exitCode, 0, parallel.stderr);
  assert.equal(parallel.stdout, '4224\n');
  assert.equal(parallel.stderr, '');
  const exact = await shell.exec('xan count -n /data.csv');
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, '4225\n');
  assert.equal(exact.stderr, '');
});

test('published xan reports native input errors through the shell', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  const missing = await shell.exec('xan count /missing.csv');
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr, 'xan count: failed to open /missing.csv: No such file or directory (os error 2)\n');
  const directory = await shell.exec('xan count /');
  assert.equal(directory.exitCode, 1);
  assert.equal(directory.stdout, '');
  assert.equal(directory.stderr, 'xan count: Is a directory (os error 21)\n');
});
