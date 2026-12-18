import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';
import { setattrFusePath } from '@poe-code/safe-fs/runtime-core';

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

test('bundled fd preserves nanosecond modification-time cutoffs through the shell', async () => {
  const fs = await fixture({ before: '', equal: '', after: '' });
  const cutoff = 1704067200000000002n;
  for (const [name, offset] of [['before', -1n], ['equal', 0n], ['after', 1n]] as const) {
    await setattrFusePath(fs, '/work/' + name, { mtimeNs: cutoff + offset });
  }
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    for (const [flag, stdout] of [['--changed-before', 'before\n'], ['--changed-within', 'after\n']]) {
      const result = await shell.exec(`fd -I ${flag} 2024-01-01T00:00:00.000000002Z`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, stdout);
    }
  } finally { await shell.dispose(); }
});
