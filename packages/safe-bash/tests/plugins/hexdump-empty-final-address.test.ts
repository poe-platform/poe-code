import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled hexdump suppresses empty final addresses through shell redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(hexdumpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('hexdump -e \'1/1 "%02x" "end=%_Ax\\n"\' > /output');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal((await readFuseFile(fs, "/output")).length, 0);

  const alias = await shell.exec('hd -s 4 -e \'1/1 "%02x" "end=%_Ax\\n"\'', { stdin: "ab" });
  assert.deepEqual([alias.exitCode, alias.stdout, alias.stderr], [0, "end=2\n", ""]);
});
