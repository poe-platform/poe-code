import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { evalSyncFd, fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd requires size units and preserves byte-sized searches', async () => {
  const fs = await fixture({ one: 'x', two: 'xx' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    const invalid = await shell.exec('fd -I -S 1');
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, '');
    assert.equal(invalid.stderr, "fd: invalid size '1'\n");
    const valid = await shell.exec('fd -I -S 1b');
    assert.equal(valid.exitCode, 0);
    assert.equal(valid.stdout, 'one\n');
    assert.equal(valid.stderr, '');
    assert.equal(evalSyncFd(['-I', '-S', '1'], '/work', () => {
      assert.fail('invalid sizes must defer before filesystem traversal');
    }), undefined);
  } finally { await shell.dispose(); }
});
