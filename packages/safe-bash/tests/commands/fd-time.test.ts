import assert from 'node:assert/strict';
import test from 'node:test';
import { setattrFusePath } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd parses compound durations and rejects malformed epochs through the shell', async t => {
  t.mock.method(Date, 'now', () => 5_400_000);
  const fs = await fixture({ before: '', boundary: '', after: '' });
  for (const [name, mtimeNs] of [['before', -1n], ['boundary', 0n], ['after', 1n]] as const) {
    await setattrFusePath(fs, '/work/' + name, { mtimeNs });
  }
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  t.after(() => shell.dispose());
  for (const [flag, stdout] of [['--changed-before', 'before\n'], ['--changed-within', 'after\n']]) {
    const result = await shell.exec(`fd -I ${flag} 1h30m`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, stdout);
  }
  for (const time of ['@', '@garbage']) {
    const result = await shell.exec(`fd -I --changed-before ${time}`);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, `fd: invalid time '${time}'\n`);
  }
});
