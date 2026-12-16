import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../src/shell/shell.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('bundled Node formats console values and supports collection and exception assertions', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`node -e '
    const assert = require("assert/strict");
    assert.deepEqual(new Map([["key", new Set([1, 2])]]), new Map([["key", new Set([2, 1])]]));
    assert.throws(() => { throw new TypeError("bad"); }, TypeError);
    console.log({a: 1}, [1, 2]);
    console.warn("%s %d", "warning", 4);
    assert.rejects(Promise.reject(new Error("bad")), /bad/).then(() => console.log("%s %d", "value", 3));
  '`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '{ a: 1 } [ 1, 2 ]\nvalue 3\n');
  assert.equal(result.stderr, 'warning 4\n');
});
