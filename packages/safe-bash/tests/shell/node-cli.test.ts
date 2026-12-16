import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../src/shell/shell.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('bundled Node completion matches the supported CLI', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  try {
    const completion = await shell.exec('node --completion-bash');
    assert.equal(completion.exitCode, 0, completion.stderr);
    assert.equal(completion.stderr, '');
    assert.ok(completion.stdout.includes('--check'));
    assert.ok(!completion.stdout.includes('--enable-source-maps'));
    const unsupported = await shell.exec('node --enable-source-maps -p 42');
    assert.equal(unsupported.exitCode, 2);
    assert.equal(unsupported.stdout, '');
    assert.ok(unsupported.stderr.includes('--enable-source-maps'));
    const expression = await shell.exec('node -p 42');
    assert.equal(expression.exitCode, 0, expression.stderr);
    assert.equal(expression.stdout, '42\n');
  } finally { await shell.dispose(); await fs.destroy(); }
});
