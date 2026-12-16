import assert from "node:assert/strict";
import test from "node:test";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published hexdump defaults to double precision through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(hexdumpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('hexdump -e \'"%f\\n"\'', {
    stdin: Buffer.from("000000000000f03f", "hex")
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1.000000\n");
  assert.equal(result.stderr, "");
});
