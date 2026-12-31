import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../src/shell/index.js';
import { nodeCommands } from '../src/commands/node/index.js';

test('bundled Node keeps overwritten Error stacks out of JSON and keys', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  try {
    const result = await shell.exec(`node -e '
      const error = new TypeError("message", {cause: "source"});
      error.stack = "stable";
      console.log(JSON.stringify(error), JSON.stringify(Object.keys(error)), error.stack);
      Object.assign(error, {stack: "assigned"});
      console.log(JSON.stringify(error), error.stack);
      delete error.stack;
      error.stack = "visible";
      console.log(JSON.stringify(error));
    '`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, '{} [] stable\n{} assigned\n{"stack":"visible"}\n');
  } finally { await shell.dispose(); await fs.destroy(); }
});
