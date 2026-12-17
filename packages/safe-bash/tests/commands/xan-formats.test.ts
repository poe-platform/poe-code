import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { xanCommands } from '../../src/commands/xan/index.js';

test('published xan converts structured data through pipelines and virtual binary files', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('xan from -f json --root people | xan to json --strings id', {
    stdin: '{"people":[{"id":"001","score":2}]}',
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '[{"id":"001","score":2}]\n');
  await writeFuseFile(fs, '/data.csv', new TextEncoder().encode('n\n2\n3\n'));
  const binary = await shell.exec('xan to npy /data.csv -o /data.npy');
  assert.equal(binary.exitCode, 0, binary.stderr);
  assert.equal(binary.stdout, '');
  assert.equal((await readFuseFile(fs, '/data.npy'))[0], 147);
  const decoded = await shell.exec('xan from /data.npy');
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout, 'dim_0\n2\n3\n');
});
