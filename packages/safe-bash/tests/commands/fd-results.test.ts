import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd accepts unlimited results and hidden extension matches', async () => {
  const fs = await fixture({ '.bashrc': '', 'a.bashrc': '', 'b.txt': '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    for (const [command, stdout] of [
      ['fd -I --max-results=0', 'a.bashrc\nb.txt\n'],
      ['fd -I -H -e bashrc', '.bashrc\na.bashrc\n'],
      ['fd -I --max-results=1', 'a.bashrc\n'],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, stdout);
    }
  } finally { await shell.dispose(); }
});
