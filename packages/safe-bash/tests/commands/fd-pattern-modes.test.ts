import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd rejects conflicting pattern modes and retains standalone matching', async () => {
  const fs = await fixture({ 'a.txt': '', 'b.txt': '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    const result = await shell.exec('fd -I -gF a');
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'fd: --glob and --fixed-strings cannot be combined\n');
    for (const command of ["fd -I -g 'a.*'", "fd -I -F 'a.'"]) {
      const match = await shell.exec(command);
      assert.equal(match.exitCode, 0, match.stderr);
      assert.equal(match.stdout, 'a.txt\n');
    }
  } finally { await shell.dispose(); }
});
