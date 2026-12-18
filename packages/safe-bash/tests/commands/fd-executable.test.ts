import assert from 'node:assert/strict';
import test from 'node:test';
import { setattrFusePath } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd retains executable filtering with an explicit file type', async () => {
  const fs = await fixture({ noexec: '', yesexec: '' });
  await setattrFusePath(fs, '/work/noexec', { mode: 0o644 });
  await setattrFusePath(fs, '/work/yesexec', { mode: 0o755 });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    const result = await shell.exec('fd -I -tf -tx');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, 'yesexec\n');
  } finally { await shell.dispose(); }
});
