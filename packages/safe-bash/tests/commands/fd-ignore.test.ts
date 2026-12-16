import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd respects virtual ignore sources and local overrides', async () => {
  const fs = await fixture({
    'keep.txt': '', 'skip.txt': '', 'global.txt': '',
    '.git/info/exclude': 'skip.txt\n',
    '.fdignore': '!keep.txt\n',
    rules: 'keep.txt\n',
    '/config/fd/ignore': 'global.txt\n',
  });
  const shell = new Shell({ fs, cwd: '/work', env: { XDG_CONFIG_HOME: '/config' } }).use(fdCommands());
  try {
    for (const [command, stdout] of [
      ['fd -t f -e txt --ignore-file rules', 'keep.txt\n'],
      ['fd -I -t f -e txt --ignore-file rules', 'global.txt\nskip.txt\n'],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, stdout);
    }
  } finally { await shell.dispose(); }
});
