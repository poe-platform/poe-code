import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirFusePath, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd retains empty files and directories alongside symlink type', async t => {
  const fs = await fixture({ 'empty-file': '', 'full-file': 'x', 'full-dir/child': 'x' });
  await mkdirFusePath(fs, '/work/empty-dir');
  await symlinkFusePath(fs, 'empty-file', '/work/link');
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('fd -I -te -tl');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'empty-dir/\nempty-file\n');
});
