import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/index.js';
import { csvcutCommands, evalSyncCsvcut } from '../../src/commands/csvcut/index.js';

const encoder = new TextEncoder();
const input = '"n","other"\n0,"keep"\n-0,"keep"\n"0",""\n٢,""\nnan,""\n';
const expected = 'line_number,n\n1,0\n2,2.0\n3,nan\n';

for (const quoting of [2, 4]) {
  test(`csvcut synchronous quoting ${quoting} filters numeric zero`, () => {
    const args = [`-u${quoting}`, '-xc1', '-l'];
    assert.equal(evalSyncCsvcut(encoder.encode(input), args), expected);
    assert.equal(evalSyncCsvcut(undefined, [...args, '/input'], () => encoder.encode(input)), expected);
  });

  test(`bundled csvcut quoting ${quoting} matches synchronous and streaming execution`, async t => {
    for (const options of [{}, { limits: {} }]) {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs }).use(csvcutCommands(options));
      t.after(() => shell.dispose());
      await writeFuseFile(fs, '/input', encoder.encode(input));
      const result = await shell.exec(`csvcut -u${quoting} -xc1 -l /input > /output`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, '');
      assert.deepEqual(await readFuseFile(fs, '/output'), encoder.encode(expected));
      assert.deepEqual(await readFuseFile(fs, '/input'), encoder.encode(input));
    }
  });
}
