import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { Shell } from '../../src/shell/shell.js';
import { csvcutCommands } from '../../src/commands/csvcut/index.js';

test('bundled csvcut accepts Unicode decimal options through the shell', async (t) => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvcutCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('csvcut -K١ -u０ -z２', { stdin: 'ignored\na\nxy\n' });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'a\nxy\n');
  assert.equal(result.stderr, '');
  const invalid = await shell.exec('csvcut -K²', { stdin: 'a\nx\n' });
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, '');
});
