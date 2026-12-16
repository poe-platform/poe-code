import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { writeFuseFile, readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/index.js';
import { csvcutCommands, evalSyncCsvcut } from '../../src/commands/csvcut/index.js';

const csv = new TextEncoder().encode('name,city\nAda,London\n');
test('csvcut sync evaluation leaves compressed paths to the streaming decoder', () => {
  for (const suffix of ['gz', 'bz2', 'xz']) {
    assert.equal(evalSyncCsvcut(undefined, ['-c', 'city', '/data.csv.' + suffix], () => csv), undefined);
  }
  assert.equal(evalSyncCsvcut(undefined, ['-c', 'city', '/data.csv'], () => csv), 'city\nLondon\n');
});

test('bundled csvcut decompresses named files and rejects disguised plaintext', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvcutCommands());
  t.after(() => shell.dispose());
  const compressed = new Uint8Array(gzipSync(csv));
  await writeFuseFile(fs, '/data.csv.gz', compressed);
  const result = await shell.exec('csvcut -c city /data.csv.gz');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'city\nLondon\n');
  assert.equal(result.stderr, '');
  assert.deepEqual(await readFuseFile(fs, '/data.csv.gz'), compressed);
  for (const suffix of ['gz', 'bz2', 'xz']) {
    await writeFuseFile(fs, '/invalid.' + suffix, csv);
    const result = await shell.exec('csvcut -c city /invalid.' + suffix);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'csvcut: Invalid compressed CSV input\n');
  }
});
