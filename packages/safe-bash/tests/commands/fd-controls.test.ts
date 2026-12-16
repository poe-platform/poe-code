import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd applies owner filters and traversal overrides through the shell', async () => {
  const fs = await fixture({ 'dir/file.txt': '', 'other.txt': '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    for (const [command, stdout] of [
      ["fd -I -g --regex --mount -L --no-follow -a --relative-path -o 0 'file[.]txt$'", 'dir/file.txt\n'],
      ["fd -I --xdev --owner '!0'", ''],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, stdout);
    }
  } finally { await shell.dispose(); }
});
