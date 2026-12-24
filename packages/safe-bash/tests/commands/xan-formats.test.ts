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
  assert.equal(result.stdout, '[\n  {\n    "id": "001",\n    "score": 2\n  }\n]\n');
  await writeFuseFile(fs, '/data.csv', new TextEncoder().encode('n\n2\n3\n'));
  const binary = await shell.exec('xan to npy /data.csv -o /data.npy');
  assert.equal(binary.exitCode, 0, binary.stderr);
  assert.equal(binary.stdout, '');
  assert.equal((await readFuseFile(fs, '/data.npy'))[0], 147);
  const decoded = await shell.exec('xan from /data.npy');
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout, 'dim_0\n2\n3\n');
});

// Conversion contracts from medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e.
test('published xan text conversion requires one column and supports selection', async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xanCommands());
  t.after(() => shell.dispose());
  const input = 'name,score\nAda,2\n';
  const rejected = await shell.exec('xan to txt', { stdin: input });
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.stdout, '');
  assert.match(rejected.stderr, /exactly one column/);
  for (const [command, stdin] of [
    ['xan to txt -s name', input],
    ['xan to txt', 'name\nAda\n'],
  ] as const) {
    const result = await shell.exec(command, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, 'Ada\n');
  }
});

test('published xan samples 512 JSON rows and preserves large integer text', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  const stdin = 'n\n' + '1\n'.repeat(512) + '9007199254740993\n';
  const sampled = await shell.exec('xan to json -o /sampled.json', { stdin });
  assert.equal(sampled.exitCode, 0, sampled.stderr);
  assert.equal(sampled.stderr, '');
  assert.equal(sampled.stdout, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/sampled.json')),
    '[\n' + '  {\n    "n": 1\n  },\n'.repeat(512) + '  {\n    "n": "9007199254740993"\n  }\n]\n');
  const complete = await shell.exec('xan to json --sample-size -1', { stdin });
  assert.equal(complete.exitCode, 0, complete.stderr);
  assert.equal(complete.stderr, '');
  assert.equal(complete.stdout,
    '[\n' + '  {\n    "n": "1"\n  },\n'.repeat(512) + '  {\n    "n": "9007199254740993"\n  }\n]\n');
});
