import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd preserves forced decorations and plain path output', async () => {
  const fs = await fixture({ 'dir/file.txt': 'contents' });
  const shell = new Shell({ fs, cwd: '/work', env: { LS_COLORS: 'di=34:*.txt=35' } }).use(fdCommands());
  try {
    for (const [command, stdout] of [
      ['fd -I -t f --color=always', '\x1b[34mdir/\x1b[0m\x1b[35mfile.txt\x1b[0m\n'],
      ['fd -I -t f --hyperlink=always', '\x1b]8;;file:///work/dir/file.txt\x1b\\dir/file.txt\x1b]8;;\x1b\\\n'],
      ['fd -I -t f --strip-cwd-prefix=never', './dir/file.txt\n'],
      ['fd -I -t f', 'dir/file.txt\n'],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, stdout, command);
    }
  } finally { await shell.dispose(); }
});
