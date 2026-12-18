import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd rejects incompatible filters and preserves valid ranges', async () => {
  const fs = await fixture({ a: '', 'sub/b': '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    const conflict = await shell.exec('fd -I --exact-depth 1 -d 2');
    assert.equal(conflict.exitCode, 2);
    assert.equal(conflict.stdout, '');
    assert.ok(conflict.stderr.includes('cannot be combined'));
    const valid = await shell.exec('fd -I --min-depth 2 -d 1');
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, '');
    assert.equal(valid.stderr, '');
  } finally { await shell.dispose(); }
});
