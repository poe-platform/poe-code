import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/core.js';
import { xanCommands } from '../../src/commands/xan/index.js';

test('pinned xan reshapes virtual files and composes new commands with selection', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/rows.csv', new TextEncoder().encode('name,jan,feb\nAlice,1,2\nBob,3,4\n'));
  const result = await shell.exec("xan unpivot jan,feb -N month -V count /rows.csv -o /long.csv && xan run 'transform name upper(_) | select name,month' /long.csv");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'name,month\nALICE,jan\nALICE,feb\nBOB,jan\nBOB,feb\n');
  assert.equal(result.stderr, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/long.csv')), 'name,month,count\nAlice,jan,1\nAlice,feb,2\nBob,jan,3\nBob,feb,4\n');
});
