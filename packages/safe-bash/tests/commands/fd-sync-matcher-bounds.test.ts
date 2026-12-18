import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { evalSyncFd, fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd delegates repeated glob stars and retains async search results', async () => {
  assert.equal(evalSyncFd(['-I', '-g', '*a*a*a*b'], '/work', () => {
    assert.fail('decline before filesystem traversal');
  }), undefined);
  const fs = await fixture({ 'aaaa!': '', aaab: '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  try {
    const result = await shell.exec("fd -I -g '*a*a*a*b'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'aaab\n');
    assert.equal(result.stderr, '');
  } finally { await shell.dispose(); }
});
