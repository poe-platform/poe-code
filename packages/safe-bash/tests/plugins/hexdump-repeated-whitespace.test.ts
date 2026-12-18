import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published hexdump suppresses only the final repeated whitespace byte before redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(hexdumpCommands({ dialect: "util-linux" }));
  t.after(() => shell.dispose());
  const result = await shell.exec('hexdump -e \'2/1 "%02x\\n"\' > /output', { stdin: "ab" });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "61\n62");

  const alias = await shell.exec('hd -e \'/1 "%02x  "\' -e \'2/1 "%c"\'', { stdin: "ab" });
  assert.deepEqual([alias.exitCode, alias.stdout, alias.stderr], [0, "61  62 ab", ""]);
});
