import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { csvcutCommands } from '../../src/commands/csvcut/index.js';

test('bundled csvcut reads Python codecs and respects exported input defaults', async (t) => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvcutCommands());
  t.after(() => shell.dispose());
  const windows = Uint8Array.of(97, 44, 98, 10, 233, 44, 128, 10);
  const utf16 = Buffer.from('fffe61002c0062000a00e9002c00ac200a00', 'hex');
  await writeFuseFile(fs, '/windows.csv', windows);
  await writeFuseFile(fs, '/utf16.csv', utf16);
  for (const script of [
    'csvcut -e windows-1252 -c2 /windows.csv',
    'csvcut -e utf-16 -c2 /utf16.csv',
    'PYTHONIOENCODING=cp1252 csvcut -c2 /windows.csv',
    'export PYTHONIOENCODING=cp1252; csvcut -c2 /windows.csv',
    'export PYTHONIOENCODING=ascii; csvcut -e cp1252 -c2 /windows.csv',
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'b\n€\n');
    assert.equal(result.stderr, '');
  }
  const local = await shell.exec("unset PYTHONIOENCODING; PYTHONIOENCODING=ascii; csvcut", { stdin: "a\né\n" });
  assert.equal(local.exitCode, 0, local.stderr);
  assert.equal(local.stdout, 'a\né\n');
  const invalid = await shell.exec('export PYTHONIOENCODING=unknown; csvcut /windows.csv');
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr, 'csvcut: Unsupported CSV encoding\n');
  assert.deepEqual(await readFuseFile(fs, '/windows.csv'), windows);
  assert.deepEqual(await readFuseFile(fs, '/utf16.csv'), Uint8Array.from(utf16));
});
