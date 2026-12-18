import assert from "node:assert/strict";
import test from "node:test";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled hexdump accounts for conversion nodes in its retained-memory limit", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(hexdumpCommands({
    dialect: "util-linux", limits: { maxBufferedBytes: 1000 },
  }));
  t.after(() => shell.dispose());
  // A zero-byte dump isolates format admission from input/output buffering.
  const dense = await shell.exec(`hexdump -n 0 -e '"${"%c".repeat(16)}"'`);
  assert.deepEqual([dense.exitCode, dense.stdout, dense.stderr], [
    1, "", "hexdump: buffered bytes limit exceeded\n",
  ]);
  const small = await shell.exec('hd -e \'"%c%c"\'', { stdin: "AB" });
  assert.deepEqual([small.exitCode, small.stdout, small.stderr], [0, "AB", ""]);
});
