import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../src/shell/shell.js';
import { csvkitCommands } from '../../src/commands/csvkit/index.js';

test('bundled in2csv reports corrupt workbooks without overwriting side exports', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const input = Uint8Array.of(80, 75, 3, 4);
  const existing = new TextEncoder().encode('keep this export\n');
  await writeFuseFile(fs, '/broken.xlsx', input);
  await writeFuseFile(fs, '/broken_0.csv', existing);
  const result = await shell.exec('in2csv -f xlsx --write-sheets - /broken.xlsx 2> /error');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/error')), 'BadZipFile: File is not a zip file\n');
  assert.deepEqual(await readFuseFile(fs, '/broken.xlsx'), input);
  assert.deepEqual(await readFuseFile(fs, '/broken_0.csv'), existing);
});
