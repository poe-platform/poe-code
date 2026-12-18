import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { evalSyncFd, fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd matches and excludes newline filenames in sync and shell globs', async () => {
  const files = { 'a\nb': '', ab: '', keep: '' };
  assert.equal(evalSyncFd(['-I', '-0', '-g', 'a?b'], '/work', path => path === '/work' ? {
    type: 'directory', size: 0,
    children: Object.keys(files).map(name => ({ name, type: 'file', size: 0 })),
  } : undefined, true), './a\nb\0');
  const fs = await fixture(files);
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    for (const [command, expected] of [
      ["fd -I -0 -g 'a?b'", './a\nb\0'],
      ["fd -I -0 -E 'a*b'", './keep\0'],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, '');
    }
  } finally { await shell.dispose(); }
});
