import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/shell.js';
import { standardCommands } from '../../src/commands/index.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('bundled Node drains intervals, promise timers, asynchronous children and beforeExit', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`node -e '
    const assert = require("assert/strict");
    let count = 0;
    const interval = setInterval(() => {
      if (++count === 2) {
        clearInterval(interval);
        require("child_process").exec("printf saved > /result", (error) => {
          assert.equal(error, null);
          require("timers/promises").setImmediate("done").then(console.log);
        });
      }
    }, 1);
    assert.equal(interval.unref().hasRef(), false);
    interval.ref().refresh();
    process.on("beforeExit", () => console.log("before", count));
    process.on("exit", code => console.log("exit", code));
  '`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'done\nbefore 2\nexit 0\n');
  assert.equal(result.stderr, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'saved');
  const exit = await shell.exec(`node -e 'process.exit(7); require("fs").writeFileSync("/unexpected", "bad")'`);
  assert.equal(exit.exitCode, 7, exit.stderr);
  assert.equal(exit.stdout + exit.stderr, '');
  await assert.rejects(statFusePath(fs, '/unexpected'), {code:'ENOENT'});
});
