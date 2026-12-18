import assert from 'node:assert/strict';
import test from 'node:test';
import { symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd accepts search aliases and retains invalid-count status', async () => {
  const fs = await fixture({ 'a.b': '', axb: '', 'sub/a.b': '', 'sub/deep/a.b': '' });
  await symlinkFusePath(fs, 'sub', '/work/link');
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    const result = await shell.exec("fd -I --literal --dereference --maxdepth=2 'a.b'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, 'a.b\nlink/a.b\nsub/a.b\n');
    const invalid = await shell.exec('fd --maxdepth nope');
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, '');
    assert.equal(invalid.stderr, "fd: invalid count 'nope'\n");
  } finally { await shell.dispose(); }
});
