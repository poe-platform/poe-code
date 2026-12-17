import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { xanCommands } from '../../src/commands/xan/index.js';

test('published xan previews bounded rows and accepts presentation defaults through the shell', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/rows.csv', new TextEncoder().encode('name,score\n' + Array.from({ length: 102 }, (_, i) => `row${i},${i}\n`).join('')));
  const preview = await shell.exec('xan view /rows.csv');
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.equal(preview.stderr, '');
  assert.ok(preview.stdout.includes('100 first rows'));
  assert.ok(preview.stdout.includes('row99'));
  assert.ok(!preview.stdout.includes('row100'));
  const compact = await shell.exec("XAN_VIEW_ARGS='-t compact -IM --repeat-headers never' xan v -l 1 /rows.csv");
  assert.equal(compact.exitCode, 0, compact.stderr);
  assert.equal(compact.stderr, '');
  assert.equal(compact.stdout, '\n          \nname score\nrow0     0\n…        …\n          \n\n');
  const count = await shell.exec('xan c /rows.csv');
  assert.equal(count.exitCode, 0, count.stderr);
  assert.equal(count.stdout, '102\n');
  const help = await shell.exec('xan v --help');
  assert.equal(help.exitCode, 0, help.stderr);
  assert.ok(help.stdout.includes('xan view [options]'));
  assert.ok(help.stdout.includes('--theme'));
});
