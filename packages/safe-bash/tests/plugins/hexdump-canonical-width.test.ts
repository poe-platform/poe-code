import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";

test("bundled hexdump limits canonical columns when a custom format widens the block", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(hexdumpCommands());
  try {
    const result = await shell.exec('hexdump -C -e \'32/1 "%c" "\\n"\' input > output');
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")),
      "00000000  41 42 43 44 45 46 47 48  49 4a 4b 4c 4d 4e 4f 50  |ABCDEFGHIJKLMNOP|\n" +
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef\n00000020\n");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});
