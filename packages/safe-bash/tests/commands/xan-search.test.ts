import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { xanCommands } from '../../src/commands/xan/index.js';

test('pinned xan searches virtual pattern files and preserves output on invalid regexes', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/rows.csv', new TextEncoder().encode('name\nAlice\nBob\nCarol\n'));
  await writeFuseFile(fs, '/patterns.txt', new TextEncoder().encode('^a\n^b\n'));
  const report = await shell.exec('xan search -ri --patterns /patterns.txt -U matches -k /rows.csv');
  assert.equal(report.exitCode, 0, report.stderr);
  assert.equal(report.stdout, 'name,matches\nAlice,"[""^a""]"\nBob,"[""^b""]"\nCarol,\n');
  assert.equal(report.stderr, '');
  const invalid = await shell.exec("xan search -r '[' /rows.csv -o /patterns.txt");
  assert.equal(invalid.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/patterns.txt')), '^a\n^b\n');
});
