import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc consumes borrowed input before the producer reuses its buffer", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const stdin = (async function* () {
    const buffer = new Uint8Array(1);
    for (const value of new TextEncoder().encode("1+2\n")) {
      buffer[0] = value;
      yield buffer.subarray();
    }
    buffer.fill(32);
  })();
  const result = await shell.exec("bc", { stdin });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "");
});
